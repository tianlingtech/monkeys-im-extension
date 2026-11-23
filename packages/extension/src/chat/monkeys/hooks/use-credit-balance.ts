import type { z } from "zod";
import { BalanceSchema } from "../../resources.js";
export type CreditBalance = z.infer<typeof BalanceSchema>;
