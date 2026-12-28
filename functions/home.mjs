import handler from './owner.mjs';

// Only handle page loads. POST / belongs to Netlify Forms.
export const config={path:'/',method:'GET'};
export default handler;
