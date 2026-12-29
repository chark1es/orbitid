// The developer's own settings must not decide what the tests see.
for (const name of Object.keys(process.env)) if (/^(VITE_)?ORBITID_/.test(name)) delete process.env[name];
