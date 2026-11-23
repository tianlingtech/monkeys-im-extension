import { z } from "zod";
import { chatError } from "./privacy.js";
import { DEFAULT_SERVER_ORIGIN, ServerOriginSchema } from "./server-origin.js";

const ErrorBodySchema = z.object({
  error: z.string().max(2000).optional(),
  message: z.string().max(2000).optional(),
  code: z.string().max(256).optional(),
});

export class MonkeysApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class MonkeysApi {
  private token: string | undefined;
  readonly origin: string;

  constructor(origin = DEFAULT_SERVER_ORIGIN) {
    this.origin = ServerOriginSchema.parse(origin);
  }

  setToken(token: string | undefined): void {
    this.token = token;
  }

  async json<T>(
    path: string,
    schema: z.ZodType<T>,
    init: RequestInit = {},
    authenticated = true,
  ): Promise<T> {
    const signal = init.signal
      ? AbortSignal.any([init.signal, AbortSignal.timeout(30_000)])
      : AbortSignal.timeout(30_000);
    const response = await this.request(path, { ...init, signal }, authenticated);
    try {
      return schema.parse(await response.json());
    } catch {
      throw new Error("Monkeys 返回了无效数据.");
    }
  }

  async request(
    path: string,
    init: RequestInit = {},
    authenticated = true,
  ): Promise<Response> {
    const target = new URL(path, this.origin);
    if (
      target.origin !== this.origin ||
      target.username ||
      target.password ||
      target.hash ||
      !/^\/api\/[a-zA-Z0-9/_-]+$/.test(target.pathname)
    ) {
      throw new Error("Invalid Monkeys endpoint.");
    }
    if (authenticated && !this.token) {
      throw new MonkeysApiError(401, "unauthorized", "请先登录 Monkeys.");
    }
    const headers = new Headers(init.headers);
    if (authenticated) headers.set("Authorization", `Bearer ${this.token}`);
    const signal = init.signal ?? AbortSignal.timeout(30_000);
    let response: Response;
    try {
      response = await fetch(target.href, {
        ...init,
        headers,
        signal,
        redirect: "error",
        credentials: "include",
        cache: "no-store",
      });
    } catch (error) {
      const reason = chatError(error, this.token);
      console.error("Monkeys request failed.", { endpoint: target.pathname, reason });
      if (
        !authenticated &&
        target.pathname === "/api/cli-auth/device" &&
        !signal.aborted &&
        (await this.accessRedirected(signal))
      ) {
        throw new MonkeysApiError(
          0,
          "service_access_required",
          "请先在服务网站完成访问授权, 然后返回重试登录.",
        );
      }
      throw new Error(`无法连接 Monkeys: ${reason}`);
    }
    if (!response.ok) throw await this.responseError(target.pathname, response);
    return response;
  }

  private async accessRedirected(signal: AbortSignal): Promise<boolean> {
    try {
      const response = await fetch(`${this.origin}/api/cli-auth/device`, {
        method: "GET",
        credentials: "include",
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      });
      const redirected =
        response.type === "opaqueredirect" ||
        (response.status >= 300 && response.status < 400);
      console.info("Monkeys service access check.", {
        redirected,
        status: response.status,
        responseType: response.type,
      });
      return redirected;
    } catch (error) {
      console.warn("Monkeys service access check failed.", {
        reason: chatError(error, this.token),
      });
      return false;
    }
  }

  private async responseError(path: string, response: Response): Promise<Error> {
    let body: z.infer<typeof ErrorBodySchema> = {};
    if (response.headers.get("content-type")?.includes("application/json")) {
      try {
        const parsed = ErrorBodySchema.safeParse(await response.json());
        if (parsed.success) body = parsed.data;
      } catch {
        console.warn("Monkeys error response was not valid JSON.", {
          endpoint: path,
          status: response.status,
        });
      }
    }
    const code = body.error ?? body.code ?? `http_${response.status}`;
    const reason = chatError(new Error(body.message ?? code), this.token);
    if (
      !(
        path === "/api/cli-auth/token" &&
        ["authorization_pending", "slow_down"].includes(code)
      )
    ) {
      console.error("Monkeys returned an error.", {
        endpoint: path,
        status: response.status,
        reason,
      });
    }
    return new MonkeysApiError(
      response.status,
      code,
      response.status === 401
        ? "登录已过期, 请重新登录 Monkeys."
        : path === "/api/cli-auth/device" && code === "invalid_client"
          ? "当前服务尚未支持 MIE 登录, 请在选项中检查聊天服务地址."
          : `Monkeys 请求失败 (${response.status}): ${reason}`,
    );
  }
}
