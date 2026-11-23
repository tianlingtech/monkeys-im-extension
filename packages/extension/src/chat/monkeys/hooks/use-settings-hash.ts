import { useServerOrigin } from "../../server-context.js";
export function useSettingsHash() {
  const origin = useServerOrigin();
  return {
    open: (tab: string) => {
      void chrome.tabs.create({
        url: `${origin}/account#${encodeURIComponent(tab)}`,
      });
    },
  };
}
