const BOT_LABELS: Record<string, string> = {
  default: "Điều phối",
  marketing: "Marketing",
  "sales-cskh": "Sales–CSKH",
  "ke-toan": "Kế toán",
};

export const bot = (p?: string) => BOT_LABELS[p || ""] || p || "Chưa giao";
