// Start falls through to the page router by default. Keep the API's automatic
// OPTIONS and empty 405 responses. Start already handles HEAD via GET.
export function apiMethods(...methods: Array<"GET" | "POST">) {
  const allow = ["OPTIONS", ...methods];
  if (methods.includes("GET")) allow.push("HEAD");
  return {
    OPTIONS: () => new Response(null, { status: 204, headers: { Allow: allow.sort().join(", ") } }),
    ANY: () => new Response(null, { status: 405 }),
  };
}
