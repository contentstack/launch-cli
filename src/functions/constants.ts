export const CLOUD_FUNCTIONS_DIRECTORY = 'functions';
export const CLOUD_FUNCTIONS_SUPPORTED_EXTENSION = '.js';
export const ENV_FILE_NAME = '.env';
export const DYNAMIC_ROUTE_SEGMENT = /\[(.*?)\]/g;
export const LAUNCH_JSON_FILE_NAME = 'launch.json';
export const LAUNCH_JSON_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_REDIRECT_STATUS_CODE = 308;
export const RELOAD_DEBOUNCE_MS = 200;
export const EDGE_FUNCTION_FILE_NAME = '[proxy].edge.js';
export const EDGE_BUNDLE_MAX_BYTES = 1024 * 1024;
export const EDGE_FUNCTION_PATH = `${CLOUD_FUNCTIONS_DIRECTORY}/${EDGE_FUNCTION_FILE_NAME}`;
export const EDGE_COMPATIBILITY_DATE = '2024-04-19';
export const MINIFLARE_VERSION = '4.20260730.0';

export type TerminationSignal = 'SIGINT' | 'SIGTERM' | 'SIGHUP';
export const TERMINATION_SIGNALS: TerminationSignal[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
export const SIGNAL_EXIT_CODES: Record<TerminationSignal, number> = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
