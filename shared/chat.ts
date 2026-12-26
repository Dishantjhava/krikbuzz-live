export const chatLimit = 280;
export type ChatMessage = {
  matchId: string;
  seq: number;
  sender: string;
  text: string;
  at: string;
};
export type ChatPage = { messages: ChatMessage[]; more: boolean };
