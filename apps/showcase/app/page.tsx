import { Workbench } from "./_components/workbench";

export default async function Home({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const session = typeof params.session === "string" && params.session.length > 0 ? params.session : undefined;
  const trace = typeof params.trace === "string" && params.trace.length > 0 ? params.trace : undefined;
  const fork = typeof params.fork === "string" && params.fork.length > 0 ? params.fork : undefined;
  const sheetOpen = params.sheet === "open";

  // Keying on the initial session gives a fresh `useEveAgent` store per conversation URL.
  return <Workbench key={session ?? "new"} initialSessionId={session} initialTraceId={trace} initialForkId={fork} initialSheetOpen={sheetOpen} />;
}
