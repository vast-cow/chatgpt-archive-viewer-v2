export interface MathRequest {
  source: string;
  display: boolean;
  fallback: string;
  location: string;
  warningIndex: number;
}

export interface MathInsertion {
  start: number;
  end: number;
  request: number;
}

export type MathOutcome = { html: string } | { error: string };

export function mathMarker(index: number) {
  return `<template data-render-math="${index}"></template>`;
}

export function mathInsertions(html: string): MathInsertion[] {
  return Array.from(html.matchAll(/<template data-render-math="(\d+)"><\/template>/g), (match) => ({
    start: match.index, end: match.index + match[0].length, request: Number(match[1]),
  }));
}

export async function fillMath(
  html: string, requests: MathRequest[], insertions: MathInsertion[], warnings: string[],
  convert: (request: MathRequest) => Promise<MathOutcome>,
) {
  if (!requests.length) return { html, hasMath: false, warnings };
  const diagnostics: string[] = [];
  const outcomes: MathOutcome[] = [];
  let nextWarning = 0;
  for (const request of requests) {
    while (nextWarning < request.warningIndex) diagnostics.push(warnings[nextWarning++]);
    const result = await convert(request);
    outcomes.push(result);
    if ("error" in result) diagnostics.push(`${request.location}: ${result.error}`);
  }
  while (nextWarning < warnings.length) diagnostics.push(warnings[nextWarning++]);

  let hasMath = false;
  let cursor = 0;
  const fragments: string[] = [];
  for (const { start, end, request } of insertions) {
    const result = outcomes[request];
    fragments.push(html.slice(cursor, start));
    if ("html" in result) {
      fragments.push(result.html);
      hasMath = true;
    } else {
      fragments.push(requests[request].fallback);
    }
    cursor = end;
  }
  fragments.push(html.slice(cursor));
  return { html: fragments.join(""), hasMath, warnings: diagnostics };
}
