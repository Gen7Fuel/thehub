import { documentationApi } from './documentation.api'

export const documentationService = {
  listDrafts: documentationApi.listDrafts,
  writeDraft: documentationApi.writeDraft,
  preview: documentationApi.preview,
  changeVersion: documentationApi.changeVersion,
  versionHistory: documentationApi.versionHistory,
  visibilityOptions: documentationApi.visibilityOptions,
  uploadImage: documentationApi.uploadImage,
  readImage: documentationApi.readImage,
  previewWord: documentationApi.previewWord,
  importWord: documentationApi.importWord,
  guideUpdates: documentationApi.guideUpdates,
  guideCatalog: documentationApi.guideCatalog,
  readPublished: documentationApi.readPublished,
  libraryCatalog: documentationApi.libraryCatalog,
  libraryActivity: documentationApi.libraryActivity,
  exportPdf: documentationApi.exportPdf,
}
