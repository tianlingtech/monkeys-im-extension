import { createContext, useContext } from "react";
import { DEFAULT_SERVER_ORIGIN } from "./server-origin.js";

export const ServerOriginContext = createContext(DEFAULT_SERVER_ORIGIN);
export const useServerOrigin = () => useContext(ServerOriginContext);
