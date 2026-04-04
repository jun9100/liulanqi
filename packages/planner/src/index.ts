import type { PlannedStep } from "@liulanqi/shared";

export function planFromGoal(goal: string): PlannedStep[] {
  return [
    { id: "step-1", instruction: `理解目标：${goal}` },
    { id: "step-2", instruction: "打开页面并执行必要操作" },
    { id: "step-3", instruction: "提取结构化结果并汇总" }
  ];
}
