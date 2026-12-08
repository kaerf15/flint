import type { JSX } from "react";
import { AddAccount } from "./features/onboarding/AddAccount";
import { AppDataProvider } from "./shell/AppDataProvider";
import { AppShell } from "./shell/AppShell";
import { useAppCore } from "./state/AppContext";
import { ErrorBoundary } from "./ui/ErrorBoundary";

function Routes(): JSX.Element {
  const { accounts, refreshAccounts } = useAppCore();
  if (accounts.length === 0) return <AddAccount welcome onDone={refreshAccounts} />;
  return <AppShell />;
}

/** Inside the toast provider, so toasts keep working on the crash plane. main.tsx wraps everything once more. */
export function App(): JSX.Element {
  return (
    <ErrorBoundary>
      <AppDataProvider>
        <Routes />
      </AppDataProvider>
    </ErrorBoundary>
  );
}
