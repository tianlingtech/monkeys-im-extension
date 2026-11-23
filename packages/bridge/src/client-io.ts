import type net from "node:net";

export const MAX_CLIENT_WRITE_BUFFER_BYTES = 32 * 1024 * 1024;

type WritableClientSocket = Pick<
  net.Socket,
  "destroy" | "destroyed" | "writableLength" | "write"
>;

export function writeFrameToSocket(
  socket: WritableClientSocket,
  frame: unknown,
): boolean {
  if (socket.destroyed) {
    return false;
  }
  if (socket.writableLength > MAX_CLIENT_WRITE_BUFFER_BYTES) {
    socket.destroy();
    return false;
  }
  socket.write(`${JSON.stringify(frame)}\n`);
  if (socket.writableLength > MAX_CLIENT_WRITE_BUFFER_BYTES) {
    socket.destroy();
    return false;
  }
  return true;
}
