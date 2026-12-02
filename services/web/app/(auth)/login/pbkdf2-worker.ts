// The worker that does the proof-of-work arithmetic. The widget's own bundle would
// make it from a blob: URL, which a strict Content-Security-Policy refuses. This file
// is bundled by Next into a script served from this origin instead, and the policy
// allows exactly that (worker-src 'self'). The package's worker is a self-contained
// script that sets up its own message handler when it runs.
import "altcha/workers/pbkdf2";
