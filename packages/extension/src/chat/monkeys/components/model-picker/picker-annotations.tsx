"use client";
import { createContext, useContext } from "react";
export type PickerAnnotations = {
  modelNote?: (modelId: string) => string | undefined;
  modelDisabled?: (modelId: string) => boolean;
  effortNote?: (level: string) => string | undefined;
  effortDisabled?: (level: string) => boolean;
};
export const PickerAnnotationsContext = createContext<PickerAnnotations>({});
export function usePickerAnnotations() {
  return useContext(PickerAnnotationsContext);
}
export function RowNote({ text }: { text: string | undefined }) {
  return text ? (
    <span className="shrink-0 text-[11.5px] text-muted-foreground">{text}</span>
  ) : null;
}
