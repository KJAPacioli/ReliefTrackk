import bridgeMod from '../../api/_netlify.js';
import handlerMod from '../../api/scan-id.js';

const { createNetlifyAdapter } = bridgeMod;
const handler = handlerMod.default || handlerMod;

export default createNetlifyAdapter(handler);
export const config = { path: '/api/scan-id' };
