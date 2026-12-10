function createAuthenticatedFetch({ api, fetchImpl, getToken, onUnauthorized, baseUrl }) {
  const origin = new URL(api).origin;
  return async function apiFetch(input, init = {}) {
    const url = new URL(input instanceof Request ? input.url : input, baseUrl);
    if (url.origin !== origin) return fetchImpl(input, init);
    const login = url.pathname === "/auth/login";
    const token = getToken();
    if (!login && !token) {
      onUnauthorized();
      throw new Error("請先登入");
    }
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    if (token && !login) headers.set("Authorization", `Bearer ${token}`);
    const response = await fetchImpl(input, { ...init, headers, cache: "no-store" });
    if (!login && token !== getToken()) throw new Error("登入狀態已變更，請重新操作");
    if (!login && response.status === 401) {
      onUnauthorized();
      throw new Error("登入已失效，請重新登入");
    }
    return response;
  };
}
