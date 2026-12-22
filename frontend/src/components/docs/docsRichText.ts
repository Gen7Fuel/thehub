import StarterKit from '@tiptap/starter-kit'
import { Color, TextStyle } from '@tiptap/extension-text-style'
import { DocumentationImage, DocumentationImageUpload } from './DocumentationImage'
import { sectionPermission } from './documentation'

export const docsRichText = (imagePath: (id: string) => string | undefined, imagePermission = sectionPermission) => [
  StarterKit.configure({ link: { openOnClick: false } }),
  TextStyle,
  Color,
  DocumentationImage.configure({ imagePath, imagePermission }),
  DocumentationImageUpload,
]
