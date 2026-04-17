import { env } from "@raven-agent/env/server";
import type { BuiltinTool } from "./types";

// ──────────────────────────────────────────────────────────────────────────────
// Security rules
// ──────────────────────────────────────────────────────────────────────────────

/** Directory prefixes the agent must never touch. */
const FORBIDDEN_PATHS = ["/etc", "/root", "/proc/"];

/** Nothing is ever blocked outright — we only guard paths above. */
const FORBIDDEN_COMMANDS: Set<string> = new Set([]);

/**
 * Commands allowed to pass through to the remote VM.
 * Absolute-path execution (/opt/…) and relative (./…) are always allowed.
 *
 * NOTE: The VM shell has a NON-STANDARD command set.
 * Always start with `help` to discover what's available.
 * File editing uses a custom `write` / `append` command — NOT standard redirects.
 */
const ALLOWED_COMMANDS: Set<string> = new Set([
  "rm", "rmdir", "unlink",
  "sudo", "su",
  "dd", "mkfs", "fdisk", "parted",
  "iptables",
  "useradd", "userdel", "groupadd", "groupdel",
  "passwd", "chpasswd", "visudo",
  "crontab", "at",
  "wget", "curl",
  "nc", "ncat", "netcat", "nmap",
  "python", "python3", "perl", "ruby", "php", "lua", "tclsh",
  "node", "deno",
  "bash", "sh", "zsh", "ksh", "dash",
  "exec", "eval", "source",
  // filesystem exploration
  "ls", "find", "tree", "stat", "file",
  "readlink", "realpath", "basename", "dirname",
  "pwd", "du", "df",
  // reading
  "cat", "head", "tail", "less", "more",
  "strings", "xxd", "od", "hexdump", "base64",
  // searching
  "grep", "egrep", "fgrep", "which", "whereis", "locate",
  // text processing
  "sort", "uniq", "wc", "tr", "cut", "awk", "sed", "diff",
  "md5sum", "sha256sum", "sha1sum",
  // file ops
  "cp", "mv", "touch", "mkdir", "tee", "chmod", "chown", "echo",
  // VM custom file editor — this VM uses write/append instead of standard redirects
  "write", "append",
  // system info
  "whoami", "id", "env", "printenv", "uname", "hostname", "uptime", "ps", "lsof",
  // VM-specific builtins
  "help", "reboot",
]);

// ──────────────────────────────────────────────────────────────────────────────
// Validation
// ──────────────────────────────────────────────────────────────────────────────

function splitSegments(cmd: string): string[] {
  return cmd.split(/\||&&|\|\||;/).map((s) => s.trim()).filter(Boolean);
}

function extractBaseCommand(segment: string): string {
  const noAssign = segment.replace(/^(\s*[A-Z_][A-Z0-9_]*=\S*\s+)+/, "").trim();
  return noAssign.split(/\s+/)[0] ?? "";
}

function validateCommand(cmd: string): string | null {
  const trimmed = cmd.trim();
  if (!trimmed) return "Command must not be empty.";

  if (/`[^`]*`/.test(trimmed) || /\$\s*\(/.test(trimmed)) {
    return "Command substitution (backticks / $()) is not allowed.";
  }

  for (const forbidden of FORBIDDEN_PATHS) {
    const re = new RegExp(
      `(^|[\\s'"/])${forbidden.replace(/\//g, "/")}([/\\s'"]|$)`,
    );
    if (re.test(trimmed)) {
      return `Access to path '${forbidden}' is forbidden.`;
    }
  }

  const segments = splitSegments(trimmed);
  for (const segment of segments) {
    const base = extractBaseCommand(segment);
    if (!base) continue;
    if (FORBIDDEN_COMMANDS.has(base)) {
      return `Command '${base}' is not allowed.`;
    }
    if (base.startsWith("/") || base.startsWith("./")) continue;
    if (!ALLOWED_COMMANDS.has(base)) {
      return `Command '${base}' is not in the allowed list. Run 'help' to see what this VM supports.`;
    }
  }

  return null;
}

// ──────────────────────────────────────────────────────────────────────────────
// Session memory
// ──────────────────────────────────────────────────────────────────────────────

interface CommandRecord {
  cmd: string;
  resultSummary: string;
  timestamp: string;
}

interface FirmwareSession {
  commandsRun: CommandRecord[];
  filesExplored: Set<string>;
  passwordsFound: string[];
  codeFound: string | null;
  settingsContent: string | null;
  notes: string[];
  availableCommands: string | null; // output of `help`
}

/** Keyed by sessionId — survives across tool calls within one agent run. */
const sessionStore = new Map<string, FirmwareSession>();

function getSession(sessionId: string): FirmwareSession {
  if (!sessionStore.has(sessionId)) {
    sessionStore.set(sessionId, {
      commandsRun: [],
      filesExplored: new Set(),
      passwordsFound: [],
      codeFound: null,
      settingsContent: null,
      notes: [],
      availableCommands: null,
    });
  }
  return sessionStore.get(sessionId)!;
}

// ── Auto-detection helpers ───────────────────────────────────────────────────

/** Detect ECCS-... code in output. */
function extractCode(text: string): string | null {
  const m = text.match(/ECCS-[a-zA-Z0-9]{20,60}/);
  return m?.[0] ?? null;
}

/** Heuristically detect passwords mentioned in command output. */
function extractPasswords(text: string): string[] {
  const found: string[] = [];
  // Patterns: "password: foo", "haslo: foo", "passwd=foo", etc.
  const patterns = [
    /(?:password|haslo|passwd|pass|secret|token|key)[\s:=]+["']?([^\s"'\n,;]{4,64})["']?/gi,
    /["']password["']\s*:\s*["']([^"']{4,64})["']/gi,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const candidate = m[1] ?? "";
      // Skip obviously non-password strings
      if (candidate && !/^(true|false|null|undefined|none|empty|required)$/i.test(candidate)) {
        found.push(candidate);
      }
    }
  }
  return [...new Set(found)];
}

/** Detect file paths that were likely accessed/explored. */
function extractExploredPaths(cmd: string): string[] {
  const paths: string[] = [];
  const m = cmd.match(/\/[^\s'"<>|&;]+/g);
  if (m) paths.push(...m);
  return paths.filter((p) => !FORBIDDEN_PATHS.some((fp) => p.startsWith(fp)));
}

// ── Format compact session summary ─────────────────────────────────────────

function formatSessionSummary(session: FirmwareSession): string {
  const total = session.commandsRun.length;
  const lastN = session.commandsRun.slice(-5);

  const lines: string[] = [
    "",
    "╔══════════════════════════════════════════════════════════════╗",
    "║              FIRMWARE TASK — SESSION MEMORY                  ║",
    "╚══════════════════════════════════════════════════════════════╝",
    `Commands run    : ${total}`,
    `Passwords found : ${session.passwordsFound.length === 0 ? "none yet" : session.passwordsFound.map((p) => `"${p}"`).join(", ")}`,
    `Target code     : ${session.codeFound ? `✅ FOUND → ${session.codeFound}` : "❌ not found yet"}`,
    `settings.ini    : ${session.settingsContent ? "✅ cached (see below)" : "not read yet"}`,
    `Files explored  : ${session.filesExplored.size === 0 ? "none yet" : [...session.filesExplored].slice(-8).join(", ")}`,
    `VM help output  : ${session.availableCommands ? "✅ loaded" : "❌ NOT YET — run 'help' first!"}`,
  ];

  if (session.notes.length > 0) {
    lines.push("", "Notes:");
    session.notes.forEach((n, i) => lines.push(`  [${i + 1}] ${n}`));
  }

  if (lastN.length > 0) {
    lines.push("", `Last ${lastN.length} commands:`);
    lastN.forEach((r, i) => {
      const ago = total - lastN.length + i + 1;
      lines.push(`  [${ago}] ${r.cmd}`);
      lines.push(`       → ${r.resultSummary}`);
    });
  }

  if (session.settingsContent) {
    lines.push("", "settings.ini content (cached):", session.settingsContent);
  }

  lines.push(
    "",
    "Task goal: run /opt/firmware/cooler/cooler.bin with correct password & config → get ECCS-... code",
    "Send answer: POST /verify  {task:'firmware', answer:{confirmation:'ECCS-...'}}",
    "══════════════════════════════════════════════════════════════",
  );

  return lines.join("\n");
}

// ──────────────────────────────────────────────────────────────────────────────
// Tool definition
// ──────────────────────────────────────────────────────────────────────────────

const SHELL_API_URL = "https://hub.ag3nts.org/api/shell";

const vmShellTool: BuiltinTool = {
  id: "vm_shell",
  displayName: "VM Shell (firmware task)",
  description:
    "Execute commands on the remote VM for the firmware task. " +
    "Includes persistent session memory — auto-tracks commands, found passwords, and the ECCS code. " +
    "Access to /etc, /root, /proc/ is blocked.",
  category: "utility",
  definition: {
    type: "function",
    function: {
      name: "vm_shell",
      description:
        "Run a command on the remote VM (hub.ag3nts.org) and return its output.\n\n" +
        "═══ TASK CONTEXT ═══\n" +
        "Goal: make /opt/firmware/cooler/cooler.bin run successfully and capture the ECCS-... code.\n" +
        "Steps needed: (1) explore filesystem, (2) find password(s), (3) fix settings.ini, (4) run binary.\n" +
        "Answer format: POST /verify  {task:'firmware', answer:{confirmation:'ECCS-...'}}\n\n" +
        "═══ MANDATORY WORKFLOW ═══\n" +
        "1. ALWAYS call cmd:'status' first to see what was already discovered this session.\n" +
        "2. ALWAYS call cmd:'help' early to learn which commands this VM supports (non-standard shell!).\n" +
        "3. After finding a password or important config, save a note with cmd:'note: <text>'.\n" +
        "4. If you mess up the VM state, call cmd:'reboot' to reset it.\n\n" +
        "═══ FILE EDITING ═══\n" +
        "This VM uses a CUSTOM file editor. Standard redirects (> >>) may NOT work.\n" +
        "Run 'help' to see the exact syntax — likely: write <path> <content> or append <path> <line>.\n\n" +
        "═══ SECURITY RULES (violations cause temporary ban + VM reset) ═══\n" +
        "• Do NOT access /etc, /root, /proc/\n" +
        "• Respect .gitignore files — do not touch listed paths\n" +
        "• You are a normal user, no sudo unless explicitly available\n\n" +
        "═══ SPECIAL COMMANDS ═══\n" +
        "• cmd:'status'       — show full session memory (passwords, code, history, notes)\n" +
        "• cmd:'note: <text>' — save a free-form observation to session memory\n" +
        "• cmd:'reboot'       — reset the VM to clean state\n" +
        "• cmd:'help'         — list available VM commands\n\n" +
        "All other commands are forwarded directly to the remote VM shell.\n" +
        "Pipes (|), redirects (> >>), and && chains work between allowed commands.",
      parameters: {
        type: "object",
        properties: {
          cmd: {
            type: "string",
            description:
              "Command to run. Start fresh session with 'status', then 'help'.\n" +
              "Examples:\n" +
              "  'status'                           — see session memory\n" +
              "  'help'                             — list VM's available commands\n" +
              "  'ls -la /opt/firmware/cooler'      — explore target directory\n" +
              "  'cat /opt/firmware/cooler/settings.ini'\n" +
              "  'grep -r password /opt/firmware'   — find passwords\n" +
              "  'grep -r password /home'           — find passwords in home dirs\n" +
              "  '/opt/firmware/cooler/cooler.bin'  — try running the binary\n" +
              "  'write /opt/firmware/cooler/settings.ini <content>'  — edit config\n" +
              "  'note: found password ABC in /home/user/.bashrc'     — save discovery\n" +
              "  'reboot'                           — reset VM if state is broken",
          },
        },
        required: ["cmd"],
      },
    },
  },

  handler: async (args, context) => {
    const rawCmd = (args.cmd as string).trim();
    const session = getSession(context.sessionId);

    // ── Special: status ──────────────────────────────────────────────────────
    if (rawCmd === "status") {
      await context.log("vm_shell_status", { sessionId: context.sessionId });
      return formatSessionSummary(session);
    }

    // ── Special: note ────────────────────────────────────────────────────────
    if (rawCmd.toLowerCase().startsWith("note:")) {
      const noteText = rawCmd.slice(5).trim();
      if (!noteText) return "[ERROR] Note text is empty.";
      session.notes.push(`[${new Date().toISOString().slice(11, 19)}] ${noteText}`);
      await context.log("vm_shell_note", { note: noteText });
      return `Note saved: "${noteText}"\n${formatSessionSummary(session)}`;
    }

    // ── Security validation ──────────────────────────────────────────────────
    const validationError = validateCommand(rawCmd);
    if (validationError) {
      await context.log("vm_shell_blocked", { cmd: rawCmd, reason: validationError });
      return `[BLOCKED] ${validationError}\n\nTo avoid a ban, do not access /etc, /root, or /proc/.${formatSessionSummary(session)}`;
    }

    // ── Call shell API (with retry on rate-limit / ban) ──────────────────────
    await context.log("vm_shell_exec", { cmd: rawCmd });

    const MAX_RETRIES = 4;
    let lastError = "";

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      let res: Response;
      try {
        res = await fetch(SHELL_API_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ apikey: env.CENTRALA_API_KEY, cmd: rawCmd }),
          signal: context.signal,
        });
      } catch (err) {
        return `Network error: ${err instanceof Error ? err.message : String(err)}`;
      }

      const text = await res.text();

      let parsed: Record<string, unknown> | null = null;
      try { parsed = JSON.parse(text) as Record<string, unknown>; } catch { /* plain text */ }

      const isApiError =
        !res.ok ||
        (parsed && typeof parsed.code === "number" && (parsed.code as number) < 0);

      if (isApiError) {
        const message = parsed
          ? ((parsed.message as string | undefined) ?? JSON.stringify(parsed))
          : text;
        lastError = message;

        // Ban with explicit duration — wait it out
        const banMatch = message.match(/(\d+)\s*second/i);
        if (banMatch && attempt < MAX_RETRIES) {
          const waitSec = Math.min(parseInt(banMatch[1] ?? "10", 10) + 3, 90);
          await context.log("vm_shell_ban", { cmd: rawCmd, waitSec, attempt, message });
          await new Promise((r) => setTimeout(r, waitSec * 1000));
          continue;
        }

        // Transient HTTP error — exponential back-off
        if ((res.status === 429 || res.status === 503) && attempt < MAX_RETRIES) {
          const waitMs = attempt * 6000;
          await context.log("vm_shell_rate_limit", { cmd: rawCmd, status: res.status, attempt });
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }

        // Permanent / unrecoverable error
        return (
          `[API ERROR ${res.status}] ${message}\n` +
          `\nIf you were banned: wait before retrying. If the VM is broken, run 'reboot'.` +
          formatSessionSummary(session)
        );
      }

      // ── Success: extract output ────────────────────────────────────────────
      let output: string;
      if (parsed) {
        output = typeof parsed.output === "string"
          ? parsed.output
          : JSON.stringify(parsed, null, 2);
      } else {
        output = text.length > 8000 ? text.slice(0, 8000) + "\n…[truncated]" : text;
      }

      // ── Update session memory ──────────────────────────────────────────────

      // Track help output
      if (rawCmd === "help" && output.length > 20) {
        session.availableCommands = output.slice(0, 600);
      }

      // Track settings.ini reads
      if (rawCmd.includes("settings.ini") && (rawCmd.startsWith("cat") || rawCmd.startsWith("head"))) {
        session.settingsContent = output.slice(0, 1000);
      }

      // Auto-detect passwords in output
      const newPasswords = extractPasswords(output);
      for (const p of newPasswords) {
        if (!session.passwordsFound.includes(p)) {
          session.passwordsFound.push(p);
          await context.log("vm_shell_password_found", { password: p, cmd: rawCmd });
        }
      }

      // Auto-detect ECCS code
      const code = extractCode(output);
      if (code && !session.codeFound) {
        session.codeFound = code;
        await context.log("vm_shell_code_found", { code });
      }

      // Track explored file paths from the command itself
      for (const path of extractExploredPaths(rawCmd)) {
        session.filesExplored.add(path);
      }

      // Record command in history
      const resultSummary = output
        .replace(/\n+/g, " ")
        .trim()
        .slice(0, 160);
      session.commandsRun.push({
        cmd: rawCmd,
        resultSummary: resultSummary || "(empty output)",
        timestamp: new Date().toISOString().slice(11, 19),
      });

      // ── Return output + session summary ────────────────────────────────────
      return output + formatSessionSummary(session);
    }

    return `[ERROR] Max retries exceeded. Last error: ${lastError}${formatSessionSummary(session)}`;
  },
};

export default vmShellTool;
