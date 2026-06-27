/**
 * API 서버의 base URL을 반환합니다.
 *
 * api-server는 /api 접두사로 마운트되어 있으며, externalPort 80으로 노출됩니다.
 * 따라서 모든 API 호출은 `{origin}/api/...` 형태입니다.
 *
 * VITE_API_URL이 설정된 경우 그 값을 우선 사용합니다.
 */
export function getBaseUrl(): string {
  const envUrl = import.meta.env.VITE_API_URL as string | undefined;
  if (envUrl) return envUrl.replace(/\/+$/, "");

  // api-server는 externalPort 80 = 현재 origin 루트의 /api 경로
  return `${window.location.origin}/api`;
}
