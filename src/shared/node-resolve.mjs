// Node only: the SDK's ESM build imports paths without extensions, which Bun resolves and Node does not.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith('.') || !['ERR_MODULE_NOT_FOUND', 'ERR_UNSUPPORTED_DIR_IMPORT'].includes(error.code)) throw error;
      for (const suffix of ['.js', '/index.js']) {
        try { return next(specifier + suffix, context); } catch {}
      }
      throw error;
    }
  },
});
