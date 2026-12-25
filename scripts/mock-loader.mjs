export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'sdk') {
    return {
      url: new URL('./mock-sdk.mjs', import.meta.url).href,
      shortCircuit: true,
    };
  }
  if (specifier === './config.js' || specifier === '../lib/config.js') {
    return {
      url: new URL('./mock-config.mjs', import.meta.url).href,
      shortCircuit: true,
    };
  }
  if (specifier === './seed.js') {
    return {
      url: new URL('./mock-seed.mjs', import.meta.url).href,
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}
