"use client";

import ModelCatalogAdmin from "@/app/tools/ModelCatalogAdmin";
import SectionHeader from "../_components/SectionHeader";

export default function ModelsSettingsPage() {
  return (
    <>
      <SectionHeader
        title="Models"
        description="See which model each bot runs on and how it connects, and add models from any provider."
      />
      <ModelCatalogAdmin />
    </>
  );
}
