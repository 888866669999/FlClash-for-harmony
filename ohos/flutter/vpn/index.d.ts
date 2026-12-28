export interface Request {
  text: string;
  socket: number;
}

export const listen: (filesDir: string) => boolean;
export const nextRequest: () => Request | undefined;
export const reply: (text: string, tunnel: number) => boolean;
export const pending: () => boolean;
export const finish: (receipt: string) => boolean;
