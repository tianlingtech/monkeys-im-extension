import { MonkeysApi, MonkeysApiError } from "./api.js";
import { MonkeysAuth } from "./auth.js";
import { loadCatalog } from "./catalog.js";
import { chatError } from "./privacy.js";
import {
  ChatStateSchema,
  MAX_ATTACHMENTS,
  MAX_FILE_BYTES,
  type ChatCommand,
  type ChatEvent,
  type ChatState,
} from "./protocol.js";
import { ChatRun } from "./run.js";
import { requestResource } from "./resources.js";
import { uploadFile, type UploadedFile } from "./upload.js";
import { gateByMembershipTier } from "./monkeys/lib/membership/model-gating.js";
import { DEFAULT_SERVER_ORIGIN } from "./server-origin.js";
import { writeUiLocale, type UiLocale } from "./locales.js";

interface PendingAttachment {
  name: string;
  mediaType: string;
  status: "uploading" | "ready" | "error";
  controller: AbortController;
  file?: UploadedFile;
}

export class ChatSession {
  private readonly api: MonkeysApi;
  private readonly auth: MonkeysAuth;
  private state = ChatStateSchema.parse({
    phase: "signed_out",
    models: [],
    attachments: [],
  });
  private readonly attachments = new Map<string, PendingAttachment>();
  private login: AbortController | undefined;
  private loginCleanup: Promise<void> = Promise.resolve();
  private init: Promise<void> | undefined;
  private windowId: number | undefined;
  private disposed = false;
  private accountEpoch = 0;
  private run: ChatRun;

  constructor(
    private readonly output: (event: ChatEvent) => void,
    origin = DEFAULT_SERVER_ORIGIN,
  ) {
    this.api = new MonkeysApi(origin);
    this.auth = new MonkeysAuth(this.api);
    this.state = { ...this.state, serverOrigin: this.api.origin };
    this.run = this.createRun();
  }

  async command(command: ChatCommand): Promise<void> {
    if (this.disposed) return;
    if (command.type === "ping") return;
    if (command.type === "initialize") {
      if (this.init) return;
      this.windowId = command.windowId;
      this.init = this.initialize();
      await this.init;
      return;
    }
    await this.init;
    if (this.disposed) return;
    if (command.type === "resource") {
      await this.resource(command);
      return;
    }
    let epoch = this.accountEpoch;
    const identityChanged = () => {
      epoch = this.accountEpoch;
    };
    try {
      switch (command.type) {
        case "login":
          await this.signIn(identityChanged);
          break;
        case "cancel_login":
          await this.cancelLogin();
          break;
        case "logout":
          await this.logout(identityChanged);
          break;
        case "new_chat":
          this.reset();
          break;
        case "approve_action":
          if (this.state.phase === "running")
            this.run.approval.respond(command.id, command.allowed);
          break;
        case "stop":
          await this.stop();
          break;
        case "upload":
          await this.upload(command);
          break;
        case "remove_attachment":
          this.removeAttachment(command.id);
          break;
        case "send":
          await this.send(command);
          break;
      }
    } catch (error) {
      if (epoch === this.accountEpoch) await this.failure(error);
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.accountEpoch += 1;
    const stopping = this.run.stop().catch((error: unknown) => {
      console.error("Disconnected chat stop failed.", chatError(error));
    });
    this.clearAttachments();
    await this.cancelLogin();
    await stopping;
  }

  private async initialize(): Promise<void> {
    const epoch = this.accountEpoch;
    try {
      if ((await this.auth.load()) && !this.disposed) await this.loadAccount();
    } catch (error) {
      if (!this.disposed && epoch === this.accountEpoch) await this.failure(error);
    }
    this.publish();
  }

  private async loadAccount(signal?: AbortSignal): Promise<void> {
    const epoch = this.accountEpoch;
    const [user, catalog] = await Promise.all([
      this.auth.profile(signal),
      loadCatalog(this.api, signal),
    ]);
    signal?.throwIfAborted();
    if (this.disposed || epoch !== this.accountEpoch) return;
    await this.cacheLocale(user.locale);
    signal?.throwIfAborted();
    if (this.disposed || epoch !== this.accountEpoch) return;
    if (this.state.phase === "signing_in") this.emit({ type: "reset" });
    this.state = { ...this.state, ...catalog, user, phase: "ready" };
    this.publish();
  }

  private async signIn(identityChanged: () => void): Promise<void> {
    await this.loginCleanup;
    if (this.disposed || this.state.user || this.login) return;
    this.accountEpoch += 1;
    identityChanged();
    this.run = this.createRun();
    const controller = new AbortController();
    this.login = controller;
    this.state = { ...this.state, phase: "signing_in" };
    this.publish();
    try {
      await this.auth.login(controller.signal, (loginCode) => {
        this.state = { ...this.state, loginCode };
        this.publish();
      });
      controller.signal.throwIfAborted();
      await this.loadAccount(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (this.login === controller) {
        this.login = undefined;
        if (!this.state.user) this.state = { ...this.state, phase: "signed_out" };
        this.publish();
      }
    }
  }

  private async cancelLogin(): Promise<void> {
    const controller = this.login;
    controller?.abort();
    this.login = undefined;
    if (controller)
      this.loginCleanup = Promise.all([this.auth.clear(), this.cacheLocale()]).then(
        () => undefined,
      );
    if (!this.state.user)
      this.state = { ...this.state, phase: "signed_out", loginCode: undefined };
    this.publish();
    await this.loginCleanup;
  }

  private async logout(identityChanged: () => void): Promise<void> {
    if (this.state.phase === "signing_out") return;
    this.accountEpoch += 1;
    const clearLocale = this.cacheLocale();
    identityChanged();
    this.state = { ...this.state, phase: "signing_out" };
    this.publish();
    await this.cancelLogin();
    try {
      await this.run.stop();
    } catch (error) {
      console.error("Logout run stop failed.", chatError(error));
    }
    try {
      await this.auth.logout();
    } finally {
      await clearLocale;
      this.clearAttachments();
      this.state = ChatStateSchema.parse({
        phase: "signed_out",
        serverOrigin: this.api.origin,
        models: [],
        attachments: [],
      });
      this.run = this.createRun();
      this.emit({ type: "reset" });
      this.publish();
    }
  }

  private reset(): void {
    if (
      this.state.phase === "running" ||
      this.state.phase === "stopping" ||
      this.state.phase === "signing_out"
    )
      return;
    this.clearAttachments();
    this.run = this.createRun();
    this.emit({ type: "reset" });
    this.publish();
  }

  private async send(command: Extract<ChatCommand, { type: "send" }>): Promise<void> {
    if (this.state.phase !== "ready" || this.windowId === undefined) {
      throw new Error("当前无法发送消息.");
    }
    const model = this.state.models.find((model) => model.id === command.modelId);
    if (!model?.selectable || !model.active || model.audienceHidden) {
      throw new Error("所选模型不可用, 请重新选择.");
    }
    if (command.effort && !model.efforts.includes(command.effort)) {
      throw new Error("所选推理强度不可用.");
    }
    if (
      !gateByMembershipTier({
        viewerTier: this.state.viewerMembershipTier,
        row: {
          minMembershipTier: model.requiredMembershipTier,
          effortMembershipTiers: model.effortMembershipTiers,
        },
        effort: command.effort,
      }).ok
    )
      throw new Error("当前会员等级无法使用此模型或推理强度.");
    const files = this.readyFiles();
    if (!command.text && !files.length) throw new Error("请先输入消息或添加附件.");
    this.state = { ...this.state, phase: "running" };
    this.publish();
    const run = this.run;
    const epoch = this.accountEpoch;
    try {
      await run.send({ ...command, model, files, windowId: this.windowId });
    } catch (error) {
      if (!run.cancelled) throw error;
    } finally {
      if (
        this.run === run &&
        this.accountEpoch === epoch &&
        this.state.phase === "running"
      ) {
        this.state = { ...this.state, phase: this.state.user ? "ready" : "signed_out" };
        this.publish();
      }
    }
  }

  private readyFiles(): (UploadedFile & { name: string })[] {
    return [...this.attachments.values()].map((item) => {
      if (item.status !== "ready" || !item.file) throw new Error("附件尚未准备好.");
      return { ...item.file, name: item.name };
    });
  }

  private async stop(): Promise<void> {
    if (this.state.phase !== "running" && this.state.phase !== "stopping") return;
    this.state = { ...this.state, phase: "stopping" };
    this.publish();
    const run = this.run;
    const epoch = this.accountEpoch;
    await run.stop();
    if (
      this.run !== run ||
      this.accountEpoch !== epoch ||
      this.state.phase !== "stopping"
    )
      return;
    this.state = { ...this.state, phase: this.state.user ? "ready" : "signed_out" };
    this.emit({ type: "notice", text: "已停止." });
    this.publish();
  }

  private async upload(
    command: Extract<ChatCommand, { type: "upload" }>,
  ): Promise<void> {
    if (
      this.state.phase !== "ready" ||
      this.attachments.size >= MAX_ATTACHMENTS ||
      this.attachments.has(command.id)
    )
      throw new Error("当前无法添加更多附件.");
    const bytes = Uint8Array.from(atob(command.base64), (char) => char.charCodeAt(0));
    if (!bytes.length || bytes.length > MAX_FILE_BYTES)
      throw new Error("附件大小无效.");
    const item: PendingAttachment = {
      name: command.name,
      mediaType: command.mediaType,
      status: "uploading",
      controller: new AbortController(),
    };
    this.attachments.set(command.id, item);
    this.publish();
    try {
      const file = await uploadFile(
        this.api,
        new File([bytes], command.name, { type: command.mediaType }),
        item.controller.signal,
      );
      if (this.attachments.get(command.id) === item) {
        this.attachments.set(command.id, {
          ...item,
          file,
          status: "ready",
          mediaType: file.contentType,
        });
      }
    } catch (error) {
      if (
        !item.controller.signal.aborted &&
        this.attachments.get(command.id) === item
      ) {
        this.attachments.set(command.id, { ...item, status: "error" });
        throw error;
      }
    } finally {
      this.publish();
    }
  }

  private removeAttachment(id: string): void {
    if (this.state.phase !== "ready") return;
    this.attachments.get(id)?.controller.abort();
    this.attachments.delete(id);
    this.publish();
  }

  private clearAttachments(): void {
    for (const item of this.attachments.values()) item.controller.abort();
    this.attachments.clear();
  }

  private async resource(command: Extract<ChatCommand, { type: "resource" }>) {
    const epoch = this.accountEpoch;
    try {
      if (!this.state.user || this.state.phase === "signing_out") {
        throw new Error("请先登录 Monkeys.");
      }
      const data = await requestResource(
        this.api,
        command.resource,
        command.method,
        command.body,
      );
      if (epoch !== this.accountEpoch) throw new Error("账号已退出.");
      this.emit({ type: "resource_result", requestId: command.requestId, data });
      if (command.resource === "defaults" && command.method === "PUT") {
        const catalog = await loadCatalog(this.api);
        if (epoch !== this.accountEpoch) return;
        this.state = { ...this.state, ...catalog };
        this.publish();
      }
    } catch (error) {
      this.emit({
        type: "resource_result",
        requestId: command.requestId,
        error: chatError(error),
      });
      if (
        error instanceof MonkeysApiError &&
        error.status === 401 &&
        epoch === this.accountEpoch
      )
        await this.failure(error);
    }
  }

  private createRun(): ChatRun {
    const epoch = this.accountEpoch;
    const run = new ChatRun(
      this.api,
      (event) => {
        if (epoch !== this.accountEpoch || this.run !== run) return;
        if (event.type === "accepted") {
          this.clearAttachments();
          this.publish();
        }
        this.emit(event);
      },
      (balance) => {
        if (epoch !== this.accountEpoch || this.run !== run) return;
        this.state = { ...this.state, balance: `${balance.toLocaleString()} credits` };
        this.publish();
      },
    );
    return run;
  }

  private async failure(error: unknown): Promise<void> {
    if (this.disposed) return;
    if (error instanceof MonkeysApiError && error.status === 401) {
      const oldRun = this.run;
      this.accountEpoch += 1;
      const invalidEpoch = this.accountEpoch;
      this.state = { ...this.state, user: undefined, models: [], phase: "signed_out" };
      this.clearAttachments();
      this.publish();
      const stopping = oldRun.stop().catch((reason: unknown) => {
        console.error("Expired chat session stop failed.", chatError(reason));
      });
      const clearLocale = this.cacheLocale();
      await this.auth.clear();
      await clearLocale;
      if (invalidEpoch === this.accountEpoch) this.run = this.createRun();
      await stopping;
      if (invalidEpoch !== this.accountEpoch) return;
    }
    const reason = chatError(error);
    console.error("Chat operation failed.", { reason });
    this.emit({ type: "notice", text: reason });
    this.publish();
  }

  private emit(event: ChatEvent): void {
    if (!this.disposed) this.output(event);
  }

  private async cacheLocale(locale?: UiLocale): Promise<void> {
    try {
      await writeUiLocale(this.api.origin, locale);
    } catch (error) {
      console.warn("Chat locale cache update failed.", {
        reason: error instanceof Error ? error.name : "Unknown locale storage failure.",
      });
    }
  }
  private publish(): void {
    const attachments = [...this.attachments].map(([id, item]) => ({
      id,
      name: item.name,
      mediaType: item.mediaType,
      status: item.status,
    }));
    this.emit({ type: "state", state: { ...this.state, attachments } });
  }
}
