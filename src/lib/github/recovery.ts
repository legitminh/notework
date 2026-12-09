import { createContext } from 'svelte';

export const [getGitHubRecovery, setGitHubRecovery] = createContext<{
  available: (id: string) => boolean;
  label: (id: string) => string | undefined;
  reconnect: (id: string) => Promise<boolean>;
}>();
