"use client";

import { ADMIN_ONLY_NOTE, useIsAdmin } from "@/lib/useIsAdmin";
import ModelCatalogAdmin from "@/app/tools/ModelCatalogAdmin";
import SectionHeader from "../_components/SectionHeader";

export default function ModelsSettingsPage() {
  const canManage = useIsAdmin();
  return (
    <>
      <SectionHeader
        title="Models"
        description={canManage
          ? "See which model each bot runs on and how it connects, and add models from any provider."
          : `See which model each bot runs on and how it connects. ${ADMIN_ONLY_NOTE}`}
      />
      <ModelCatalogAdmin canManage={canManage} />
    </>
  );
}
