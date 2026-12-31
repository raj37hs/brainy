// Browser-visible installation identifiers, not management credentials.
// Fail closed unless this specific trusted eRGADX service is configured.
module.exports = function getErgadxConfig(env = process.env) {
  const sdkUrl = env.ERGADX_SDK_URL;
  const publisherId = env.ERGADX_PUBLISHER_ID;
  const installToken = env.ERGADX_INSTALL_TOKEN;
  if (sdkUrl !== 'https://ergadx-delivery.bronzylens8.chatgpt.site/sdk.js' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(publisherId || '') ||
      !/^[0-9a-f]{64}$/i.test(installToken || '')) return { enabled: false };
  return { enabled: true, sdkUrl, publisherId, installToken };
};
