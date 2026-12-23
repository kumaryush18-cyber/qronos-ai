export function formatUsdNanos(nanos: unknown, digits = 4): string {
  const value = Math.max(0, Number(nanos) || 0) / 1e9;
  return `$${value.toFixed(digits)}`;
}

function csvCell(value: unknown): string {
  const text = value == null ? "" : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

type UsageBucket = {
  requests?: number;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  paygChargeNanos?: number;
  paygChargeUsd?: number;
  tokenPlanTokensUsed?: number;
  paygEquivalentNanos?: number;
  paygEquivalentUsd?: number;
  errors?: number;
  day?: string;
  modelId?: string;
  billingSource?: string;
  label?: string;
  keyPrefix?: string | null;
  endUserId?: string;
};

export type PartnerUsageCsvInput = {
  partnerName: string;
  rangeLabel: string;
  usage: {
    durable?: boolean;
    source?: string;
    wallet?: { paygBalanceNanos?: number; paygBalanceUsd?: number; codingPlanTokens?: number };
    totals?: UsageBucket;
    byModel?: UsageBucket[];
    byBillingSource?: UsageBucket[];
    byKey?: UsageBucket[];
    daily?: UsageBucket[];
    topUsers?: UsageBucket[];
  };
};

export function buildPartnerUsageCsv(input: PartnerUsageCsvInput): string {
  const lines: string[] = [];
  const push = (...cells: unknown[]) => lines.push(cells.map(csvCell).join(","));
  const pushBucket = (label: string, row: UsageBucket) => {
    push(
      label,
      row.requests ?? 0,
      row.inputTokens ?? 0,
      row.outputTokens ?? 0,
      row.totalTokens ?? 0,
      formatUsdNanos(row.paygChargeNanos),
      row.tokenPlanTokensUsed ?? 0,
      formatUsdNanos(row.paygEquivalentNanos),
      row.errors ?? 0,
    );
  };
  const bucketHeader = (firstColumn: string) => push(
    firstColumn, "requests", "input_tokens", "output_tokens", "total_tokens",
    "payg_charge_usd", "token_plan_tokens_used", "payg_equivalent_usd", "errors",
  );

  push("Partner usage report");
  push("Partner", input.partnerName);
  push("Range", input.rangeLabel);
  push("Report source", input.usage.durable ? "durable rollup" : "usage events fallback");
  push("PAYG wallet balance USD", Number(input.usage.wallet?.paygBalanceUsd ?? 0).toFixed(4));
  push("Token Plan tokens remaining", input.usage.wallet?.codingPlanTokens ?? 0);
  lines.push("");
  push("Summary");
  bucketHeader("scope");
  pushBucket("totals", input.usage.totals ?? {});
  lines.push("");

  const sections: Array<[string, string, UsageBucket[], string[]]> = [
    ["By model", "model", input.usage.byModel ?? [], ["modelId"]],
    ["By billing source", "billing_source", input.usage.byBillingSource ?? [], ["billingSource"]],
    ["By API key", "key", input.usage.byKey ?? [], ["label", "keyPrefix", "billingSource"]],
    ["Daily", "day", input.usage.daily ?? [], ["day"]],
    ["Top end users", "end_user", input.usage.topUsers ?? [], ["endUserId"]],
  ];
  for (const [title, firstColumn, rows, fields] of sections) {
    push(title);
    if (title === "By API key") {
      push(firstColumn, "key_prefix", "billing_source", "requests", "total_tokens", "payg_charge_usd", "token_plan_tokens_used", "payg_equivalent_usd");
      for (const row of rows) {
        push(
          row.label ?? "Unknown key",
          row.keyPrefix ?? "",
          row.billingSource ?? "",
          row.requests ?? 0,
          row.totalTokens ?? 0,
          formatUsdNanos(row.paygChargeNanos),
          row.tokenPlanTokensUsed ?? 0,
          formatUsdNanos(row.paygEquivalentNanos),
        );
      }
    } else if (title === "Top end users") {
      push(firstColumn, "requests", "total_tokens", "payg_charge_usd");
      for (const row of rows) {
        push(row.endUserId ?? "", row.requests ?? 0, row.totalTokens ?? 0, formatUsdNanos(row.paygChargeNanos));
      }
    } else {
      const columns = fields.length === 2 ? [firstColumn, fields[1]!] : [firstColumn];
      push(...columns, "requests", "input_tokens", "output_tokens", "total_tokens", "payg_charge_usd", "token_plan_tokens_used", "payg_equivalent_usd", "errors");
      for (const row of rows) {
        const keyValue = fields.length === 2 ? [(row as any)[fields[0]!], (row as any)[fields[1]!]] : [(row as any)[fields[0]!]];
        push(
          ...keyValue,
          row.requests ?? 0,
          row.inputTokens ?? 0,
          row.outputTokens ?? 0,
          row.totalTokens ?? 0,
          formatUsdNanos(row.paygChargeNanos),
          row.tokenPlanTokensUsed ?? 0,
          formatUsdNanos(row.paygEquivalentNanos),
          row.errors ?? 0,
        );
      }
    }
    lines.push("");
  }
  return lines.join("\r\n");
}

export function downloadTextCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
