export async function summarizeStepOutcome(instruction: string, raw: string): Promise<string> {
  return `步骤“${instruction}”执行完成，原始输出长度 ${raw.length}`;
}
