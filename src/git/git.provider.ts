import { GIT_PROVIDER_EXTERNAL } from './types';

export interface ProviderScope {
  provider: string;
  namespace?: string;
  projectUid?: string;
}

export function providerScopeQuery(scope: ProviderScope): { namespace?: string } | { projectUid?: string } {
  return scope.provider === GIT_PROVIDER_EXTERNAL ? { projectUid: scope.projectUid } : { namespace: scope.namespace };
}
