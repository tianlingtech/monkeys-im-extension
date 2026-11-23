export function commitUnlockedPickerSelection<T>({
  locked,
  onChange,
  value,
}: {
  locked: boolean;
  onChange: (value: T) => void;
  value: T;
}): boolean {
  if (locked) {
    return false;
  }
  onChange(value);
  return true;
}
