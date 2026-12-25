export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'sdk') {
    return {
      url: new URL('./mock-sdk.mjs', import.meta.url).href,
      shortCircuit: true,
    };
  }
  return nextResolve(specifier, context);
}
