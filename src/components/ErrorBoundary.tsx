import { Component, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

const RELOAD_FLAG = 'fund-guru:stale-chunk-reload';

/**
 * A tab left open across a deploy still asks for the old hashed chunks. GitHub
 * Pages answers with 404.html, so the dynamic import rejects. The wording is
 * Chrome's, Firefox's, Safari's, then Vite's own preload failure.
 */
const isStaleChunk = (error: Error) =>
  /dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(
    error.message,
  );

/** True the first time only, so a chunk that is really gone cannot loop. */
const claimReload = () => {
  try {
    if (sessionStorage.getItem(RELOAD_FLAG)) return false;
    sessionStorage.setItem(RELOAD_FLAG, '1');
    return true;
  } catch {
    return false; // storage blocked: no guard available, so no automatic reload
  }
};

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    if (isStaleChunk(error) && claimReload()) window.location.reload();
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <Card role="alert" className="mx-auto mt-16 max-w-md text-center">
        <CardHeader>
          <CardTitle>Something went wrong</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            {isStaleChunk(error)
              ? 'A newer version of Fund Guru has been published. Reload to pick it up.'
              : error.message}
          </p>
          <Button onClick={() => window.location.reload()}>Reload</Button>
        </CardContent>
      </Card>
    );
  }
}
