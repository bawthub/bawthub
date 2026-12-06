-- TASK-2880: the Google Tasks import and the Google Keep task import are
-- removed. Drops their five tables whole (links before sources); no surviving
-- table is altered and no row of one is read or rewritten.
-- DropTable
DROP TABLE "GoogleTaskLink";

-- DropTable
DROP TABLE "GoogleTasksSource";

-- DropTable
DROP TABLE "GoogleTasksConnection";

-- DropTable
DROP TABLE "KeepTaskImport";

-- DropTable
DROP TABLE "KeepImportSource";
