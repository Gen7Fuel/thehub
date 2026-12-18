import { createContext, useContext, useState, useEffect } from "react"
import { useAuth } from "./AuthContext"

interface SiteContextType {
  selectedSite: string
  setSelectedSite: (site: string) => void
}

const SiteContext = createContext<SiteContextType | undefined>(undefined)

export const SiteProvider = ({ children }: { children: React.ReactNode }) => {
  const { user } = useAuth()
  const [selectedSite, setSelectedSite] = useState<string>("")

  // Seed from user.location once auth loads, but never overwrite a user's explicit pick
  useEffect(() => {
    if (!selectedSite && user?.location) {
      setSelectedSite(user.location)
    }
  }, [user?.location])

  return (
    <SiteContext.Provider value={{ selectedSite, setSelectedSite }}>
      {children}
    </SiteContext.Provider>
  )
}

export const useOptionalSite = () => useContext(SiteContext)

export const useSite = () => {
  const context = useOptionalSite()
  if (!context) throw new Error("useSite must be used within a SiteProvider")
  return context
}
