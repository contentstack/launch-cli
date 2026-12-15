import { GIT_PROVIDER_EXTERNAL } from './types';

export interface ProviderScope {
  provider: string;
  namespace?: string;
  projectUid?: string;
}

export function providerScopeQuery(scope: ProviderScope): { namespace?: string } | { projectUid?: string } {
  if (scope.provider === GIT_PROVIDER_EXTERNAL) {
    return { projectUid: scope.projectUid };
  }

  return { namespace: scope.namespace };
}
