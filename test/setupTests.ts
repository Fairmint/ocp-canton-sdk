// Silences @daml/types template registration logs.
jest.spyOn(console, 'debug').mockImplementation(() => {});

afterEach(() => {
  jest.clearAllMocks();
  // No jest.resetModules() here: it would clear fixture state.
});
