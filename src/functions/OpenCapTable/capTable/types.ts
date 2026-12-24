/** Base parameters required for all CapTable operations. */
export interface CapTableOperationParams {
  capTableContractId: string;
}

export interface AddToCapTableParams<TData> extends CapTableOperationParams {
  data: TData;
}

export interface EditInCapTableParams<TData> extends CapTableOperationParams {
  id: string;
  data: TData;
}

export interface DeleteFromCapTableParams extends CapTableOperationParams {
  id: string;
}
