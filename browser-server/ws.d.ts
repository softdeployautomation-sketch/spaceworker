declare module "ws" {
  interface WsEvent {
    data: string;
  }
  class WebSocket {
    constructor(url: string);
    addEventListener(type: string, listener: (event: WsEvent) => void): void;
    removeEventListener(type: string, listener: (event: WsEvent) => void): void;
    send(data: string): void;
    close(): void;
    readonly readyState: number;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
  }
  export { WebSocket, WsEvent };
}
