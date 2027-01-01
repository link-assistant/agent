import { spyOn } from 'bun:test';
import { Token } from '../../src/util/token';

// Preload only in mock gateway children. Each CLI otherwise has to initialize
// the entire o200k vocabulary for tiny prompts. token.ts covers the real BPE.
spyOn(Token, 'countTokens').mockImplementation((input) => ({
  count: Token.estimate(input),
  precise: false,
}));
