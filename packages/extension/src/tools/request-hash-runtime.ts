import { sha256 } from "@noble/hashes/sha2.js";

export const create = () => sha256.create();
