import {
  GraphicsDiagnosticsInputSchema,
  JavascriptExecInputSchema, TabsContextInputSchema,
  HoverInputSchema, InspectElementInputSchema, SetViewportInputSchema,
  WaitForInputSchema, RequestInputSchema,
  ComputerInputSchema,
  FindInputSchema,
  FormInputInputSchema,
  GetPageTextInputSchema,
  NavigateInputSchema,
  ReadPageInputSchema,
  ReadConsoleMessagesInputSchema,
  ReadNetworkRequestsInputSchema,
  ReadNetworkRequestInputSchema,
  PreparedFileInputInputSchema,
  ObservationHistoryInputSchema,
  ScreenshotDiagnosticsInputSchema,
  TOOL_DEFINITIONS,
  CookiesListInputSchema,
  TabsCloseInputSchema,
  TabsCreateInputSchema,
  type ToolName,
} from "@mie/tool-defs/schemas";

import { graphicsDiagnostics } from "./graphics-diagnostics.js";
import { javascriptExec } from "./javascript-exec.js";
import { sameOriginRequest } from "./same-origin-request.js";
import { hover } from "./frame-click.js";
import { inspectElement } from "./element-inspection.js";
import { setViewport } from "./viewport.js";
import { waitFor } from "./wait-for.js";
import { computer } from "./computer.js";
import { find } from "./find.js";
import { formInput } from "./form-input.js";
import { setPasswordFromFile } from "./password-input.js";
import { getPageText } from "./get-page-text.js";
import { navigate } from "./navigate.js";
import { readPage } from "./read-page.js";
import { readConsoleMessages, readNetworkRequests } from "./observability.js";
import { readNetworkRequest } from "./network-request.js";
import { setInputFiles } from "./input-files.js";
import { handleObservationHistory } from "./observation-history.js";
import { cookiesList } from "./cookies.js";
import { tabsClose, tabsContext, tabsCreate } from "./tabs.js";
import { ToolError } from "../errors.js";
import { screenshotDiagnostics } from "../diagnostics/screenshot-trace.js";

export interface ToolExecutionContext {
  timeoutMs?: number;
}

type ToolHandler = (
  args: unknown,
  context: ToolExecutionContext,
) => Promise<Record<string, unknown>>;

const handlers = {
  graphics_diagnostics: async (args, context) =>
    await graphicsDiagnostics(GraphicsDiagnosticsInputSchema.parse(args), context.timeoutMs),
  javascript_exec: async (args, context) =>
    await javascriptExec(JavascriptExecInputSchema.parse(args), context.timeoutMs),
  hover: async (args) => await hover(HoverInputSchema.parse(args)),
  inspect_element: async (args) =>
    await inspectElement(InspectElementInputSchema.parse(args)),
  set_viewport: async (args) => await setViewport(SetViewportInputSchema.parse(args)),
  wait_for: async (args, context) =>
    await waitFor(WaitForInputSchema.parse(args), context.timeoutMs),
  request: async (args, context) =>
    await sameOriginRequest(RequestInputSchema.parse(args), context.timeoutMs),
  profiles_list: async () => {
    throw new ToolError("TOOL_ERROR", "Profile discovery is handled by the MCP server.");
  },
  profiles_launch: async () => {
    throw new ToolError("TOOL_ERROR", "Profile launch is handled by the MCP server.");
  },
  tabs_context: async (args) => await tabsContext(TabsContextInputSchema.parse(args)),
  tabs_create: async (args, context) =>
    await tabsCreate(TabsCreateInputSchema.parse(args), context.timeoutMs),
  tabs_close: async (args, context) =>
    await tabsClose(TabsCloseInputSchema.parse(args), context.timeoutMs),
  cookies_list: async (args) => await cookiesList(CookiesListInputSchema.parse(args)),
  navigate: async (args, context) =>
    await navigate(NavigateInputSchema.parse(args), context.timeoutMs),
  computer: async (args) => await computer(ComputerInputSchema.parse(args)),
  read_page: async (args) => await readPage(ReadPageInputSchema.parse(args)),
  find: async (args, context) =>
    await find(FindInputSchema.parse(args), context.timeoutMs),
  form_input: async (args) => await formInput(FormInputInputSchema.parse(args)),
  set_password_from_file: async (args) => await setPasswordFromFile(args),
  get_page_text: async (args) => await getPageText(GetPageTextInputSchema.parse(args)),
  read_console_messages: async (args) =>
    await readConsoleMessages(ReadConsoleMessagesInputSchema.parse(args)),
  read_network_requests: async (args) =>
    await readNetworkRequests(ReadNetworkRequestsInputSchema.parse(args)),
  read_network_request: async (args) =>
    await readNetworkRequest(ReadNetworkRequestInputSchema.parse(args)),
  set_input_files: async (args) =>
    await setInputFiles(PreparedFileInputInputSchema.parse(args)),
  observation_history: async (args) =>
    await handleObservationHistory(ObservationHistoryInputSchema.parse(args)),
  screenshot_diagnostics: async (args) =>
    await screenshotDiagnostics(ScreenshotDiagnosticsInputSchema.parse(args)),
} satisfies Record<ToolName, ToolHandler>;

export const TOOL_HANDLERS = new Map<ToolName, ToolHandler>(
  TOOL_DEFINITIONS.map((definition) => [
    definition.name,
    handlers[definition.name],
  ]),
);
