import { LoaderCircle } from 'lucide-react'

export function StartupSplash({ status }: { status: string }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-background px-6 text-center">
      <img src="/icons/icon-192.png" alt="" className="size-20 rounded-2xl shadow-lg" />
      <div className="space-y-2">
        <h1 className="text-xl font-bold">Centering Manager</h1>
        <p className="text-sm text-muted-foreground">{status}</p>
      </div>
      <LoaderCircle aria-label="Loading" className="size-6 animate-spin text-primary" />
    </main>
  )
}
