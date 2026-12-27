import type { SliceRequest } from "@server/slicer";
import type { OwnModel } from "@shared/calibration";

/** The slice request for the "own-model" test: the upload as the one object on a plate, placed as the person laid it, not arranged. */
export function ownModelRequest(model: Pick<OwnModel, "name" | "matrix"> & { file: string }, filament: string, common: Omit<SliceRequest, "objects" | "filaments" | "overrides" | "arrange" | "filamentOverrides"> & { filamentOverrides: Record<string, Record<string, string | string[]>[string]> }): SliceRequest {
  const { filamentOverrides, ...rest } = common;
  return {
    ...rest,
    objects: [{ file: model.file, name: model.name, transforms: [model.matrix] }],
    filaments: [filament],
    filamentOverrides: [filamentOverrides],
    overrides: {},
    arrange: false,
  };
}
