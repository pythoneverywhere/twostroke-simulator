// Проверка: физика 2Т импортируется в чистом Node (без DOM, window, localStorage).
const t0 = Date.now();
const mod = await import(process.argv[2] || "../../js/engine-core/two-stroke/gas-model.js");
console.log("ok", Object.keys(mod).length, "exports", Date.now() - t0, "ms");
