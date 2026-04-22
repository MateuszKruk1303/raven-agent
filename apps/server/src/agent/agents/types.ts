export interface AgentDefinition {
  name: string;
  type: 'user' | 'agent';
  tools: string[];
  instructions: string;
  webSearch?: boolean;
  maxSteps?: number;
}
