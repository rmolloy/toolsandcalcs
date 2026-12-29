import { pipelineEventEmit } from "./pipeline_runtime.js?rev=7b8b08ed5ec7";
export function pipelineEmitAdapterBuild(emit) {
    return (eventType, runId, payload, stageId) => {
        pipelineEventEmit(emit, eventType, runId, payload, stageId);
    };
}
