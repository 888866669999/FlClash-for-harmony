interface FlClashClient {
  exchangeControl(filesDir: string, frame: string): Promise<string>;
  readControlResult(filesDir: string): Promise<string>;
}

declare const client: FlClashClient;
export default client;
