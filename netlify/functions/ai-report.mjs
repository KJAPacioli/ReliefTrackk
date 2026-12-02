import bridgeMod from '../../api/_netlify.js';
import handlerMod from '../../api/ai-report.js';

const { createNetlifyAdapter } = bridgeMod;
const handler = handlerMod.default || handlerMod;

export default createNetlifyAdapter(handler);
export const config = { path: '/api/ai-report' };
