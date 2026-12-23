export function slashCommandKind(message: string): "preview" | "exit" | null {
  const command = message.trimEnd();
  if (!/^\/[A-Za-z]+$/.test(command)) return null;
  return command === "/exit" || command === "/quit" ? "exit" : "preview";
}
