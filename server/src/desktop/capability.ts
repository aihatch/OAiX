import { gateway } from "./gateway";
import { signGrant, type DesktopGrant, type Risk } from "./permission";

export class DesktopUnavailableError extends Error {
  constructor(message = "当前不在桌面模式，本机能力不可用") {
    super(message);
    this.name = "DesktopUnavailableError";
  }
}

/**
 * 向 Rust 提交唯一执行出口。
 * Node 只签发 grant；Rust 复验 grant、R4 红线与路径护栏后执行。
 */
export async function invokeCapability(
  tool: string,
  params: Record<string, unknown>,
  risk: Risk
): Promise<any> {
  if (!gateway.connected) throw new DesktopUnavailableError();

  const grant: DesktopGrant = signGrant(tool, params, risk);
  const result = await gateway.request({
    type: "capability.invoke",
    tool,
    grant,
  });

  return result;
}
