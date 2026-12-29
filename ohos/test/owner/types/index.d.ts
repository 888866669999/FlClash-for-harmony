export interface ObservationPort {
  send(frame: string): boolean;
  receive(): Promise<string>;
  close(): void;
}

interface FlClashClient {
  requestObservation(filesDir: string, frame: string, id: string): Promise<ObservationPort>;
  exchangeControl(filesDir: string, frame: string): Promise<string>;
  readControlResult(filesDir: string): Promise<string>;
}

declare const client: FlClashClient;
export default client;
