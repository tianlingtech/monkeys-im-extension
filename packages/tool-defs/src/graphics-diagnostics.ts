import { z } from "zod";
import { ProfileNameSchema } from "./profiles.js";

export const GRAPHICS_SCAN_LIMIT = 2000;
export const GRAPHICS_CANVAS_LIMIT = 20;
export const GraphicsDiagnosticsInputSchema = z.object({
  profile: ProfileNameSchema.optional(),
  tabId: z.number().int().positive(),
  frameId: z.string().min(1).max(256).optional(),
  maxCanvases: z.number().int().min(1).max(GRAPHICS_CANVAS_LIMIT).default(10),
}).strict();
const SizeSchema = z.object({
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative(),
}).strict();
const RectSchema = SizeSchema.extend({
  x: z.number().finite(), y: z.number().finite(),
}).strict();
const CanvasSchema = z.object({
  index: z.number().int().nonnegative().max(GRAPHICS_CANVAS_LIMIT - 1),
  buffer: SizeSchema,
  rect: RectSchema,
  cssVisible: z.boolean(),
  intersectsViewport: z.boolean(),
  webgl: z.object({
    contextLost: z.literal("unknown"),
    reason: z.literal("existing_context_reference_unavailable"),
  }).strict(),
}).strict();
export const GraphicsDiagnosticsResultSchema = z.object({
  frameId: z.string().min(1).max(256),
  visibilityScope: z.literal("frame_local_css_and_viewport"),
  viewport: SizeSchema.extend({ devicePixelRatio: z.number().finite().positive() })
    .strict(),
  canvases: z.array(CanvasSchema).max(GRAPHICS_CANVAS_LIMIT),
  scannedElements: z.number().int().min(0).max(GRAPHICS_SCAN_LIMIT),
  truncated: z.boolean(),
}).strict();
