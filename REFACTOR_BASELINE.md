# twostroke-v3 refactor baseline

## Стенд — базовые цифры (Э0.2, 2026-12-04, ветка `game`)

Модель до этапа Э1, `npm run dyno -- 2t|4t`, полный газ, обороты держит стенд. Node v22.22.2.
Эталон в `npm test` совпадает бит в бит (отклонение 0). `npm run test:browser`: 2т 9304 об/мин после газа, 4т 4776, ошибок 0.

| Мотор | Пик мощности | при об/мин | Пик момента | при об/мин |
|---|---|---|---|---|
| 2Т 125 см³ (модель) | 12.60 кВт / **16.9 л.с.** | 11 000 | **11.15 Н·м** | 10 500 |
| 4Т YZ250F (модель) | 31.93 кВт / **42.8 л.с.** | 11 500 | **30.25 Н·м** | 9 000 |
| Реальный YZ125 2006 (`docs/yz125_dyno_reference.csv`) | **33.8 л.с.** | ~11 000 | **21.9 Н·м** | — |

Особенности 2Т-кривой: провал 7000–7500 об/мин (5.1 Н·м на 7500), горб 5000–5500. Регрессию продувки на низах решено не чинить (журнал решений ТЗ).
До реального YZ125 модели 2Т не хватает ~2× по мощности — это работа Э2 (калибровка по `test:reference`).

This file captures baseline manual checks used during the decomposition.

## Smoke checklist

1. App starts from `index.html` in the main menu; «Стенд» (`#/dyno`) shows the live section, «Верстак» (`#/workbench`) — disassembly and views.
2. Throttle interaction works by mouse drag and by `W` key.
3. Kick starter interaction works by mouse drag and by `K` key.
4. Engine starts with kick (K) in ~1 s, idles ~1600 rpm, full throttle reaches the 11500 rpm limiter.
5. "Скорость времени" slow-motion shows mixture flowing intake → reed → crankcase → transfer → cylinder → exhaust.
6. Audio unlocks on first pointer interaction; idle sounds irregular (2T four-stroking), WOT bounces off the limiter; slow motion gives a low, quiet slowed sound.
7. Mobile gestures still pan/zoom on coarse-pointer devices.
8. Desktop controls still support Ctrl+wheel zoom and wheel pan.
9. "Геометрия двигателя" → "Редактировать геометрию": engine stops, handles appear; dragging updates cc / compression / port timing live; "Сохранить" persists to localStorage and restarts physics, "По умолчанию" restores DEFAULT_GEOMETRY, "Отмена" reverts.
10. "Карбюратор": idle screw changes idle rpm, air screw / pilot jet change idle mixture, main jet / needle clip change WOT / mid mixture; settings persist across reloads.
11. "Карта зажигания": dragging points changes spark advance by rpm; orange marker follows the running engine.
12. "Температура и поршень": at +20 °C a cold engine starts without choke (a few K bursts); at −15 °C only with choke (C); a warm engine with choke floods at idle. Walls, fins, piston and ring change colour with temperature; the readout shows temperatures, running clearance, ring gap, oil, scuffing.
13. Piston clearance 0.015 mm (or iron liner with 0.045 mm) + WOT from cold → "ЗАКЛИНИЛ", engine stops; after cooling it turns again, scuffing stays until "Перебрать двигатель".

## Main runtime boundaries after decomposition

- `js/ui/main.ts`: screen router (menu, workbench, dyno, stubs; `#/dyno` in the URL); screens in `js/ui/screens/`.
- `js/ui/input/engine-input.ts`, `canvas-input.ts`, `kick-throttle.ts`: engine controls and canvas navigation (was `main.js` / `bind-events.js`, removed in Э1.2).
- `js/app/geometry/section-geometry.js`, `js/app/render/section-render.js`, `gas-render.js`: section geometry and drawing moved out of `main.js`.
- `js/app/physics/gas-model.js`: 0D thermodynamics (volumes, port flows, reed, Wiebe combustion, crank dynamics, exhaust acoustics).
- `js/app/physics/carburetor.js`: slide carburetor (float bowl, float needle valve, main jet + needle + pilot, fuel inertia), fuel tap (click / F), carb drawing.
- `js/app/physics/thermal.js`: lumped thermal model (head, barrel, piston crown/skirt, ring, crankcase, exhaust pipe), clearances and seizure, oil viscosity, fuel wall film, knock delay, hot-metal colours.
- `js/app/render/thermal-render.js`: fins, temperature-coloured walls and glow, piston/ring colours, scuff marks, thermal readout.
- `js/app/physics/flow-field.js`: gas regions grid, potential-flow velocity field, mass-tracer particles, pressure map.
- `js/app/physics/update-step.js`: simulation step sequencing (time scale applied here).
- `js/app/audio/engine-sound.js`: physically generated engine sound. Gas model substeps feed sources (tailpipe and carb-mouth volume flow, throttle-slit jet speed, cylinder pressure, scuff friction, reed/piston-slap/knock impulses) → resampled to audio rate → AudioWorklet (Blob; ScriptProcessor fallback): monopole radiation ρ/(4πr)·dQ/dt with ka roll-off, Lighthill-style jet noise, structural modes, ground reflection, short outdoor reverb.
- `js/app/audio/audio-step.js`: sends the frame's sound sources to the audio processor.
- `js/app/render/draw-scene.js`: per-frame render sequencing.
- `js/app/bootstrap/orchestrator.js`: frame loop and startup bootstrap.
- `js/app/editor/geometry-editor.js`: geometry edit mode (handles, limits, save / defaults / cancel, in-place rebuild via `EngineModel.rebuildEngineGeometry`).
- `js/app/settings/user-settings.js`: persistence of `data-persist` inputs, carburetor labels/reset.
- `js/app/settings/ignition-map.js`: rpm → spark advance map (chart editor, localStorage).

## Shared module registry

Global module registry is exposed as `window.TwostrokeModules`:

- `domRefs` -> consolidated DOM references
- `simulationConstants` -> grouped constants/tuning
- `viewport` -> pan/zoom transform API
- `settings` -> pressure/mixture controls wiring
- `particleSpecies` -> species model and particle factory
- `audioState` -> WebAudio runtime state
- `store` -> centralized runtime state references
