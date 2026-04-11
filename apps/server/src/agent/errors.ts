export class UserStopError extends Error {
  constructor() {
    super("User stopped the agent");
    this.name = "UserStopError";
  }
}
