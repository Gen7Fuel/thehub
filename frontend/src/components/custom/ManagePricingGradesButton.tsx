import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'

export function ManagePricingGradesButton({ mobile = false }: { mobile?: boolean }) {
  return (
    <Button asChild className="w-full shrink-0 bg-indigo-600 text-white hover:bg-indigo-700">
      <Link to="/fuel-pricing/manageGrades" search={mobile ? { from: 'mobile' } : {}}>
        Manage Grades
      </Link>
    </Button>
  )
}
