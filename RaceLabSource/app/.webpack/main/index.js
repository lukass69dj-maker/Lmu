require('./bytenode-runtime.js');
// Inject game-path helper before loading compiled main
try {
	require('./game-path-main.js');
} catch (e) {
	console.error('Failed to load game-path-main injection:', e);
}
require('./index.jsc');
