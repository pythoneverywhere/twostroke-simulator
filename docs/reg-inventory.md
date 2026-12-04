# Опись REG (2026-12-04), 156 ключей. W — кто пишет, R — кто читает

## KEEP
isElectricStarterEnabled	W: engine-core/two-stroke/electric-starter	R: app/input/mobile-controls, app/render/section-render, app/render/transmission-render, app/ui/physics-ui, app/ui/tutorial, engine-core/two-stroke/electric-starter, engine-core/two-stroke/gas-model, ui/input/engine-input
isFullDrivetrainActive	W: engine-core/two-stroke/drivetrain	R: app/input/mobile-controls, app/render/draw-scene, app/render/engine-body-render, app/render/exterior-render, app/render/section-render, app/render/starter-render, app/render/transmission-render, app/render/wear-effects, app/settings/repair-tab, app/ui/tutorial, engine-core/two-stroke/drivetrain, engine-core/two-stroke/electric-starter, engine-core/two-stroke/gas-model, engine-core/two-stroke/wear, ui/hud/stats, ui/input/engine-input, ui/input/kick-throttle, ui/viewport/scene-fit
getIdleThrottleBase	W: engine-core/two-stroke/controls	R: app/settings/user-settings, engine-core/two-stroke/carburetor, engine-core/two-stroke/controls, engine-core/two-stroke/gas-model
engineLocalFromWorld	W: app/render/transmission-render	R: app/assembly/engine-assembly, ui/input/engine-input
getKickGeom	W: ui/input/kick-throttle	R: ui/input/kick-throttle
isFuelTapHit	W: engine-core/two-stroke/carburetor	R: ui/input/engine-input
toggleFuelTap	W: engine-core/two-stroke/carburetor	R: engine-core/two-stroke/carburetor, engine-core/two-stroke/rider-apply
requestGearShift	W: engine-core/two-stroke/drivetrain	R: engine-core/two-stroke/rider-apply
updateMobileButtons	W: app/input/mobile-controls	R: app/input/mobile-controls
updateRepairTab	W: app/settings/repair-tab	R: app/settings/repair-tab
updateIgnitionMapView	W: app/settings/ignition-map	R: app/bootstrap/orchestrator
runAudioStep	W: app/audio/audio-step	R: app/bootstrap/orchestrator
recoverSimulation	W: app/bootstrap/orchestrator	R: app/bootstrap/orchestrator
isGeometryEditorActive	W: app/editor/editor-state	R: app/assembly/engine-assembly, app/editor/geometry-editor, app/input/mobile-controls, app/physics/update-step, app/render/draw-scene, app/render/exhaust-pipe-render, app/render/exterior-render, app/views/engine-views, ui/input/canvas-input, ui/input/engine-input, ui/screens/dyno
handleGeometryEditorPointerDown	W: app/editor/geometry-editor	R: ui/input/canvas-input
handleGeometryEditorPointerMove	W: app/editor/geometry-editor	R: ui/input/canvas-input
handleGeometryEditorPointerUp	W: app/editor/geometry-editor	R: ui/input/canvas-input
getSceneWorldBounds	W: ui/viewport/scene-fit	R: fourstroke/fs-mode, ui/viewport/scene-fit
fitMobileViewToScene	W: ui/viewport/scene-fit	R: ui/viewport/scene-fit
runSimulationStep	W: app/physics/update-step	R: app/bootstrap/orchestrator
drawScene	W: app/render/draw-scene	R: ui/screens/dyno, ui/screens/workbench
updateStats	W: ui/hud/stats	R: app/bootstrap/orchestrator

## MUT
P_AMB	W: engine-core/two-stroke/gas-model, engine-core/two-stroke/thermal	R: app/physics/flow-field, app/render/exhaust-pipe-render, app/render/gas-render, engine-core/two-stroke/carburetor, engine-core/two-stroke/exhaust-pipe
reedValveLift	W: engine-core/two-stroke/engine-state, engine-core/two-stroke/gas-model	R: 
activePointerId	W: app/core, ui/input/engine-input	R: ui/input/engine-input
lastTime	W: app/core, app/state/store	R: app/state/store
simClockSec	W: app/core, app/state/store	R: app/state/store
statsUpdateTimerSec	W: app/core, app/state/store	R: app/state/store
mixtureParticleRadius	W: app/core, app/render/gas-render	R: app/physics/flow-field, app/render/gas-render
unifiedGrayPath	W: app/core, app/editor/geometry-editor, app/geometry/section-geometry, app/render/exterior-render, app/render/gas-render	R: app/geometry/section-geometry, app/render/exterior-render, app/render/gas-render

## DBG
engineCore	W: engine-core/two-stroke/two-stroke-core	R: app/bootstrap/orchestrator
createWorkerEngineCore	W: app/physics/update-step	R: 

## IMPORT (прочие — в прямой импорт)
AFR_STOICH	W: engine-core/two-stroke/gas-model	R: app/physics/flow-field, app/render/gas-render, engine-core/two-stroke/exhaust-pipe, engine-core/two-stroke/wear, fourstroke/fs-mode, ui/hud/stats
CARB_DEFAULTS	W: engine-core/two-stroke/carburetor	R: app/settings/user-settings, engine-core/two-stroke/controls
CASTING	W: app/render/engine-body-render	R: app/assembly/engine-assembly, app/render/engine-parts-render, app/render/thermal-render, app/render/transmission-render
EXHAUST_PIPE_WALL_MM	W: app/render/exhaust-pipe-render	R: app/editor/geometry-editor, app/render/exterior-render
P_AMB_SEA	W: engine-core/two-stroke/gas-model	R: engine-core/two-stroke/thermal
RHO_AMB	W: engine-core/two-stroke/gas-model	R: app/physics/flow-field
applyPose	W: app/assembly/engine-assembly	R: app/render/exhaust-pipe-render
areCaseBoltsVisible	W: app/assembly/engine-assembly	R: app/render/engine-body-render
beginDrivetrainFrame	W: engine-core/two-stroke/drivetrain	R: engine-core/two-stroke/gas-model
beginElectricStarterFrame	W: engine-core/two-stroke/electric-starter	R: engine-core/two-stroke/gas-model
buildCastingFins	W: app/render/engine-body-render	R: app/render/exterior-render, app/render/thermal-render
buildExhaustPipeRoute	W: app/render/exhaust-pipe-render	R: app/assembly/engine-assembly, app/editor/geometry-editor, app/render/exhaust-smoke, app/render/exterior-render, ui/viewport/scene-fit
carbSpec	W: —	R: app/render/exterior-render
coolDownEngineThermal	W: engine-core/two-stroke/thermal	R: app/settings/user-settings
describeDrivetrain	W: engine-core/two-stroke/drivetrain	R: ui/hud/stats
describeEngineCondition	W: app/render/thermal-render	R: app/ui/tutorial, ui/hud/stats
describeThermalCondition	W: app/render/thermal-render	R: ui/hud/stats
drawAsmPartInEngine	W: app/assembly/engine-assembly	R: app/render/draw-scene, app/render/section-render
drawAssemblyFasteners	W: app/assembly/engine-assembly	R: app/render/section-render
drawAssemblyOverlay	W: app/assembly/engine-assembly	R: app/render/draw-scene
drawCastingFinGlow	W: app/render/engine-body-render	R: app/render/thermal-render
drawCrankAndRod	W: app/render/crank-render	R: app/render/section-render
drawElectricStarterMotor	W: app/render/starter-render	R: app/render/section-render
drawEngineBodyLayer	W: app/render/engine-parts-render	R: app/assembly/engine-assembly, app/render/section-render
drawEngineBodyStack	W: app/render/engine-parts-render	R: app/render/section-render
drawEngineCasting	W: app/render/engine-body-render	R: app/render/thermal-render
drawExhaustPipeExteriorShading	W: app/render/exterior-render	R: app/render/exhaust-pipe-render
drawFreeRodFx	W: app/assembly/assembly-physics	R: app/render/section-render
drawFreeRodNicks	W: app/assembly/assembly-physics	R: app/render/section-render
drawHandlebar	W: app/render/transmission-render	R: app/input/mobile-controls, app/render/section-render
drawMobileHandlebar	W: app/input/mobile-controls	R: app/render/section-render
drawOpenCaseOverlay	W: app/assembly/engine-assembly	R: app/render/section-render
drawPistonOnFreeRod	W: app/assembly/assembly-physics	R: app/render/section-render
drawPistonPart	W: app/render/engine-parts-render	R: app/assembly/assembly-physics, app/assembly/engine-assembly, app/render/section-render
drawScuffAndSeizure	W: app/render/thermal-render	R: app/render/section-render
drawSparkPlugHole	W: app/render/engine-parts-render	R: app/assembly/engine-assembly, app/render/section-render
drawSparkPlugPart	W: app/render/engine-parts-render	R: app/assembly/engine-assembly, app/render/section-render
drawUnifiedCaseSeam	W: app/render/transmission-render	R: app/render/engine-body-render
drawWearEngineOverlay	W: app/render/wear-effects	R: app/render/section-render
drawWearPistonOverlay	W: app/render/wear-effects	R: app/render/engine-parts-render
drawYzKickStarter	W: app/render/transmission-render	R: app/render/section-render
drivetrain	W: engine-core/two-stroke/drivetrain	R: app/input/mobile-controls, app/render/transmission-render, app/render/wear-effects, app/ui/tutorial, engine-core/two-stroke/electric-starter, engine-core/two-stroke/wear, fourstroke/fs-mode, ui/hud/stats
drivetrainCrankStep	W: engine-core/two-stroke/drivetrain	R: engine-core/two-stroke/gas-model
drivetrainSpec	W: engine-core/two-stroke/drivetrain	R: app/render/transmission-render, engine-core/two-stroke/gas-model, ui/hud/stats
electricStarterAfterSubstep	W: engine-core/two-stroke/electric-starter	R: engine-core/two-stroke/gas-model
electricStarterSubstep	W: engine-core/two-stroke/electric-starter	R: engine-core/two-stroke/gas-model
endDrivetrainFrame	W: engine-core/two-stroke/drivetrain	R: engine-core/two-stroke/gas-model
endElectricStarterFrame	W: engine-core/two-stroke/electric-starter	R: engine-core/two-stroke/gas-model
engineSpec	W: engine-core/two-stroke/gas-model	R: app/physics/flow-field, app/render/exhaust-pipe-render, app/render/transmission-render, engine-core/two-stroke/exhaust-pipe
engineThermal	W: engine-core/two-stroke/thermal	R: app/bootstrap/orchestrator, app/render/crank-render, app/render/engine-body-render, app/render/engine-parts-render, app/render/exhaust-pipe-render, app/render/exhaust-smoke, app/render/exterior-render, app/render/thermal-render, app/render/wear-effects, app/settings/repair-tab, engine-core/two-stroke/drivetrain, engine-core/two-stroke/electric-starter, engine-core/two-stroke/gas-model, engine-core/two-stroke/wear, ui/hud/stats
exhaustPipe	W: engine-core/two-stroke/exhaust-pipe	R: app/assembly/engine-assembly, app/editor/geometry-editor, app/physics/flow-field, app/render/exhaust-pipe-render, app/render/exhaust-smoke, engine-core/two-stroke/gas-model, ui/hud/stats
exhaustPipeRoute	W: app/render/exhaust-pipe-render	R: app/editor/geometry-editor
exhaustSmoke	W: app/render/exhaust-smoke	R: app/editor/geometry-editor
flowField	W: app/physics/flow-field	R: app/editor/geometry-editor, app/geometry/section-geometry, app/render/gas-render
freeRod	W: app/assembly/assembly-physics	R: app/assembly/engine-assembly, app/render/section-render
gasModel	W: engine-core/two-stroke/gas-model	R: app/assembly/assembly-physics, app/assembly/engine-assembly, app/bootstrap/orchestrator, app/editor/geometry-editor, app/physics/flow-field, app/render/carburetor-render, app/render/crank-render, app/render/gas-render, app/render/section-render, app/render/starter-render, app/render/thermal-render, app/render/wear-effects, app/settings/user-settings, engine-core/assembly/assembly-state, engine-core/two-stroke/cylinder-section, engine-core/two-stroke/drivetrain, engine-core/two-stroke/exhaust-pipe, engine-core/two-stroke/thermal, engine-core/two-stroke/wear, ui/hud/stats
getAsmEngineLocalPose	W: app/assembly/engine-assembly	R: app/render/exhaust-pipe-render
getAssemblyFlowMask	W: app/assembly/assembly-physics	R: app/physics/flow-field
getAssemblyPhysics	W: engine-core/assembly/assembly-state	R: engine-core/two-stroke/gas-model
getCarbLayout	W: engine-core/two-stroke/carburetor	R: app/render/exterior-render, app/ui/tutorial, ui/viewport/scene-fit
getCarbSettings	W: engine-core/two-stroke/carburetor	R: app/settings/user-settings, engine-core/two-stroke/gas-model
getCasePieces	W: app/render/transmission-render	R: app/render/exterior-render, ui/viewport/scene-fit
getCrankAngleOffsetRad	W: app/render/crank-render	R: app/assembly/engine-assembly, app/render/section-render, app/render/wear-effects
getCylinderSectionGeom	W: engine-core/two-stroke/cylinder-section	R: app/geometry/section-geometry, app/physics/flow-field, app/render/engine-parts-render, app/render/gas-render, app/render/wear-effects, engine-core/two-stroke/engine-geometry, engine-core/two-stroke/gas-model
getCylinderTiltRad	W: app/render/transmission-render	R: app/assembly/assembly-physics, app/assembly/engine-assembly, app/editor/geometry-editor, app/render/carburetor-render, app/render/exhaust-pipe-render, app/render/exhaust-smoke, app/ui/tutorial, ui/viewport/scene-fit
getEffectiveCoolingAirSpeed	W: engine-core/two-stroke/drivetrain	R: engine-core/two-stroke/thermal
getEngineDimensions	W: engine-core/two-stroke/gas-model	R: app/editor/geometry-editor, ui/hud/stats
getExhaustPipeBounds	W: app/physics/flow-field	R: app/assembly/engine-assembly, app/render/exhaust-smoke, app/render/gas-render
getExhaustPipeDiameterAt	W: engine-core/two-stroke/exhaust-pipe	R: app/assembly/engine-assembly, app/editor/geometry-editor, app/render/exhaust-pipe-render, app/render/exhaust-smoke, app/render/exterior-render, engine-core/two-stroke/gas-model
getExhaustPipePoint	W: app/render/exhaust-pipe-render	R: app/editor/geometry-editor, app/physics/flow-field, app/render/exhaust-smoke
getExhaustPxPerMm	W: app/render/exhaust-pipe-render	R: app/assembly/engine-assembly, app/editor/geometry-editor, app/physics/flow-field, app/render/exhaust-smoke, app/render/exterior-render, fourstroke/fs-mode, ui/viewport/scene-fit
getFullKickGeom	W: app/render/transmission-render	R: app/render/exterior-render, app/render/starter-render, ui/input/kick-throttle
getGearLabel	W: engine-core/two-stroke/drivetrain	R: app/input/mobile-controls, app/render/transmission-render, ui/hud/stats
getHandlebarHit	W: app/render/transmission-render	R: app/views/engine-views, ui/input/engine-input, ui/input/kick-throttle
getIntakeRunnerBounds	W: app/physics/flow-field	R: app/render/gas-render
getMasterVolumeGain	W: app/audio/volume	R: app/audio/engine-sound
getMobileControlsHeight	W: app/input/mobile-controls	R: app/assembly/engine-assembly, fourstroke/fs-mode, ui/viewport/scene-fit
getPistonCrownTopY	W: engine-core/two-stroke/cylinder-section	R: app/geometry/section-geometry, app/physics/flow-field, app/render/engine-parts-render, app/render/gas-render
getRemovedPartNames	W: app/assembly/engine-assembly	R: app/render/thermal-render
getRodConstraint	W: app/assembly/engine-assembly	R: app/assembly/assembly-physics
getThrottleArea	W: engine-core/two-stroke/gas-model	R: 
getTimeScale	W: engine-core/two-stroke/gas-model	R: app/assembly/assembly-physics, app/core, app/physics/flow-field, app/render/carburetor-render, app/render/crank-render, app/render/exhaust-smoke, app/render/wear-effects, engine-core/two-stroke/physics-step, engine-core/two-stroke/wear, fourstroke/fs-mode
getTotalDriveRatio	W: engine-core/two-stroke/drivetrain	R: ui/hud/stats
getTransmissionLayout	W: app/render/transmission-render	R: app/render/exterior-render, app/render/starter-render, ui/viewport/scene-fit
getWearBearingFmepPa	W: engine-core/two-stroke/wear	R: engine-core/two-stroke/thermal
getWearClearanceExtraM	W: engine-core/two-stroke/wear	R: app/settings/repair-tab, engine-core/two-stroke/thermal
getWearReedPetalFraction	W: app/render/wear-effects	R: app/render/section-render
getWearRingGapExtraM	W: engine-core/two-stroke/wear	R: app/settings/repair-tab, engine-core/two-stroke/thermal
getWearRingLeakExtraM2	W: engine-core/two-stroke/wear	R: engine-core/two-stroke/thermal
getYzKickPoints	W: app/render/transmission-render	R: ui/input/kick-throttle
handleAssemblyPointerDown	W: app/assembly/engine-assembly	R: ui/input/canvas-input
handleAssemblyPointerMove	W: app/assembly/engine-assembly	R: ui/input/canvas-input
ignitionMap	W: engine-core/two-stroke/ignition	R: 
initExhaustPipe	W: engine-core/two-stroke/exhaust-pipe	R: engine-core/two-stroke/gas-model
isAltEngineView	W: app/views/engine-views	R: ui/input/canvas-input
isAsmFastenerOn	W: app/assembly/engine-assembly	R: app/render/engine-body-render
isAssemblyEnabled	W: engine-core/assembly/assembly-state	R: engine-core/two-stroke/exhaust-pipe, ui/screens/workbench
isAssemblyPartInPlace	W: app/assembly/engine-assembly	R: app/render/draw-scene, app/render/engine-parts-render, app/render/exhaust-pipe-render, app/render/exterior-render, app/render/section-render, app/views/engine-views
isEngineAssemblyIntact	W: app/assembly/engine-assembly	R: app/assembly/assembly-physics, app/render/exterior-render, app/render/section-render
isExhaustPipeRemoved	W: engine-core/two-stroke/exhaust-pipe	R: app/physics/flow-field, engine-core/two-stroke/gas-model
isExteriorView	W: app/render/exterior-render	R: app/render/carburetor-render, app/render/draw-scene, app/render/exhaust-pipe-render, app/render/gas-render
isPartInstalled	W: engine-core/assembly/assembly-state	R: engine-core/two-stroke/exhaust-pipe
isPartPhysicallyPresent	W: engine-core/assembly/assembly-state	R: engine-core/assembly/assembly-state
layoutMobileControls	W: app/input/mobile-controls	R: ui/viewport/scene-fit
navigateScreen	W: ui/main	R: 
onEnginePartsReplaced	W: app/assembly/engine-assembly	R: app/settings/configs
onScreenChange	W: ui/main	R: app/ui/tutorial
prepareGasModel	W: engine-core/two-stroke/gas-model	R: app/editor/geometry-editor
resetDrivetrainMotion	W: engine-core/two-stroke/drivetrain	R: app/editor/geometry-editor, app/settings/user-settings
resetExhaustPipeFrameVelocity	W: engine-core/two-stroke/exhaust-pipe	R: engine-core/two-stroke/gas-model
roundRectPath	W: app/render/engine-body-render	R: app/assembly/engine-assembly, app/render/engine-parts-render, app/render/exterior-render, app/render/section-render
screenAllows	W: ui/main	R: app/render/exterior-render, app/views/engine-views
showAssemblyMessage	W: app/assembly/engine-assembly	R: app/assembly/assembly-physics
stepExhaustPipe	W: engine-core/two-stroke/exhaust-pipe	R: engine-core/two-stroke/gas-model
syncExhaustDuctVolume	W: engine-core/two-stroke/exhaust-pipe	R: engine-core/two-stroke/gas-model
traceExhaustPipeBand	W: app/render/exhaust-pipe-render	R: app/editor/geometry-editor
updateCarbReadout	W: app/settings/user-settings	R: ui/hud/stats
updateElectricStarterReadout	W: app/ui/physics-ui	R: ui/hud/stats
updateExhaustPipeAverages	W: engine-core/two-stroke/exhaust-pipe	R: engine-core/two-stroke/gas-model
updateExhaustSmoke	W: app/render/exhaust-smoke	R: app/physics/update-step
updateFreeRod	W: app/assembly/assembly-physics	R: app/render/section-render
updateThermalReadout	W: app/render/thermal-render	R: ui/hud/stats
warmUpEngineThermal	W: engine-core/two-stroke/thermal	R: app/settings/user-settings
