// Модули 4Т YZ250F: js/index.js загружает их динамически только в режиме 4Т (index.html?engine=4t),
// после всех модулей 2Т; первый кадр приложения ждёт их загрузки (js/app/engine-ready.ts).
import "./fourstroke/fs-pipe.js";
import "./fourstroke/fs-physics.js";
import "./fourstroke/fs-oil.js";
import "./fourstroke/fs-particles.js";
import "./fourstroke/fs-fx.js";
import "./fourstroke/fs-render.js";
import "./fourstroke/fs-mode.js";
