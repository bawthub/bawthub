import { FormSheet } from "@/lib/ui";
import { providerDisplayName } from "@/app/models/modelProviders";
import { type CatalogModel, type ModelAccessPath } from "@/app/tools/api";
import { AccessEditor, CombinedModelEditor, SetupSheet, ValidationError } from "./ModelCatalogFields";
import { type CatalogEditors } from "./useCatalogEditors";

/** The edit forms that open over the page: a route, a model with its routes, and a provider setup. */
export function ModelCatalogSheets({ editors: { endpoint, combined, access }, models, accessPaths }: {
  editors: CatalogEditors;
  models: CatalogModel[];
  accessPaths: ModelAccessPath[];
}) {
  return (
    <>
      {endpoint.open ? <SetupSheet error={endpoint.error} providerKey={endpoint.provider} value={endpoint.value} onChange={endpoint.onChange} onSave={endpoint.onSave} onClose={endpoint.close} saving={endpoint.saving} models={models} accessPaths={accessPaths} /> : null}
      {combined.open ? <FormSheet title={`Edit ${combined.value.display_name || combined.value.model_key}`} description={`${providerDisplayName(combined.value.vendor)} · ${combined.value.model_key}`} onClose={combined.close}><ValidationError message={combined.error} /><CombinedModelEditor value={combined.value} onChange={combined.onChange} onSave={combined.onSave} saving={combined.saving} routes={combined.routes} /></FormSheet> : null}
      {access.open ? <FormSheet title={access.value.key ? `Edit ${providerDisplayName(access.value.vendor)} provider` : "Add provider"} description="Configure the account, API, or local runtime used to reach models." onClose={access.close}><ValidationError message={access.error} /><AccessEditor value={access.value} onChange={access.onChange} onSave={access.onSave} saving={access.saving} /></FormSheet> : null}
    </>
  );
}
